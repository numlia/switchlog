import { z } from 'zod';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Miniflare } from 'miniflare';
import { makeHandler } from '../time-tracking/interfaces/http.ts';
import { makeLog } from '../time-tracking/usecases/log.ts';
import { makeStore } from '../time-tracking/infrastructure/d1.ts';

export const PORT = 4173;
export const origin = 'http://127.0.0.1:' + PORT;
export async function migrationEntries(sqlDirectory: string) {
  const json = await readFile(join(sqlDirectory, 'meta/_journal.json'), 'utf8');
  const journal = z.object({ entries: z.array(z.object({ idx: z.int(), tag: z.string() })) }).parse(JSON.parse(json));
  return journal.entries.toSorted((a, b) => a.idx - b.idx);
}

export async function applyMigrations(db: D1Database, sqlDirectory: string, afterIndex = -1, throughIndex = Infinity) {
  for (const { idx, tag } of await migrationEntries(sqlDirectory)) {
    if (idx <= afterIndex || idx > throughIndex) continue;
    const sql = await readFile(join(sqlDirectory, tag + '.sql'), 'utf8');
    await db.batch(sql.split('--> statement-breakpoint').map(statement => db.prepare(statement)));
  }
}

export async function startRuntime(dist = 'dist', sqlDirectory = 'drizzle', throughIndex = Infinity, bindings = {}) {
  const script = await readFile(join(dist, 'server/index.js'), 'utf8');
  const directory = await mkdtemp(join(tmpdir(), 'switchlog-d1-'));
  const runtime = new Miniflare({
    modules: true, script, bindings, compatibilityDate: '2026-05-15',
    d1Databases: ['DB'], d1Persist: directory, host: '127.0.0.1', port: 0,
    assets: { directory: resolve(dist, 'client'), binding: 'ASSETS',
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
  });
  async function close() {
    try { await runtime.dispose(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
  try {
    const db: D1Database = await runtime.getD1Database('DB');
    await applyMigrations(db, sqlDirectory, -1, throughIndex);
    return { db, runtime, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// 本人と時計を差し替える入口はループバック専用。公開用のビルドはこのファイルを取り込まない。
async function serve() {
  const { db, runtime, close } = await startRuntime();
  const store = makeStore(db);
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '/', origin);
      let response;
      if (url.pathname.startsWith('/api/')) {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) value.forEach(item => headers.append(name, item));
          else if (value !== undefined) headers.set(name, value);
        }
        const owner = headers.get('x-test-owner') ?? 'local';
        headers.delete('oai-authenticated-user-email');
        headers.delete('oai-authenticated-user-id');
        if (/^[a-z0-9-]+$/u.test(owner) && owner !== 'anonymous') {
          headers.set('oai-authenticated-user-id', owner);
        }
        const time = headers.get('x-test-at');
        const clock = time === null ? Date.now : () => Number(time);
        const chunks = incoming.iterator({ destroyOnReturn: false });
        const body = incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : new ReadableStream<Uint8Array>({
          async pull(controller) {
            const chunk = await chunks.next();
            if (chunk.done) controller.close();
            else controller.enqueue(chunk.value);
          },
          async cancel() { await chunks.return?.(); },
        });
        const init = { method: incoming.method, headers, body, duplex: 'half' };
        response = await makeHandler(makeLog(store, clock))(new Request(url, init));
      } else {
        response = await runtime.dispatchFetch(url);
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      outgoing.writeHead(500);
      outgoing.end();
    }
  });
  server.once('error', async error => { await close(); throw error; });
  server.listen(PORT, '127.0.0.1', () => console.log(origin));
  const shutdown = () => server.close(async () => { await close(); });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await serve();
