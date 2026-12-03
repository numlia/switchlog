import { Hono } from 'hono';
import type { Context, Handler, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { BusinessError, CorruptStateError } from '../domain/tracking.ts';
import { LogError, StorageError } from '../usecases/log.ts';
import type { makeLog, Outcome, View } from '../usecases/log.ts';

type Log = ReturnType<typeof makeLog>;
type Identity = Awaited<ReturnType<Log['identify']>>;
type ApiData = View | { outcome: Outcome };
type Api = {
  Bindings: { log: Log; verifiedTransfer?: string };
  Variables: { siteAccount?: string; account?: string; identity: Identity };
};

const ACCOUNT = 'X-Switchlog-Account';
const SITE_USER_ID = 'oai-authenticated-user-id';
const VISITOR_EMAIL = 'oai-authenticated-user-email';
const siteUserId = z.string().regex(/^[^\s,]+$/u);
const ownerTransfer = z.strictObject({ account: z.string().regex(/^[0-9a-f]{64}$/u), legacyOwner: z.email() });
const STATE = '/api/state';
const OPERATIONS = '/api/operations';
const RESOLVE = '/api/operations/resolve';
const MAX_ID_LENGTH = 128;
const MAX_CONTENT_LENGTH = 1024;
const MAX_PRESET_LINES = 64;
const MAX_BODY_BYTES = 64 * 1024;
const BODY_TOO_LARGE = Symbol('body_too_large');
const identifier = z.string().min(1).refine(value => value === value.trim());
const operationId = identifier.max(MAX_ID_LENGTH);
const content = z.string().max(MAX_CONTENT_LENGTH);
const time = z.int();
const action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal(['start', 'switch']), content }),
  z.strictObject({ kind: z.literal(['interrupt', 'return', 'stop']) }),
  z.strictObject({ kind: z.literal('presets'), lines: z.array(content).max(MAX_PRESET_LINES) }),
  z.strictObject({ kind: z.literal('edit'), id: identifier, content, start: time.optional(),
    end: time.optional(), link: z.boolean() }),
  z.strictObject({ kind: z.literal('add'), content, start: time, end: time }),
  z.strictObject({ kind: z.literal('deleteRecord'), id: identifier }),
  z.strictObject({ kind: z.literal('forgetSuggestion'), source: z.enum(['recent', 'tags']), value: z.string() }),
]);
const command = z.strictObject({ opId: operationId, baseVersion: z.int().nonnegative(), action });
const resolution = z.strictObject({ opId: operationId });
const LOG_STATUS = new Map([
  ['owner_binding_conflict', 503], ['owner_verification_required', 403],
  ['receipt_expired', 410], ['invalid_receipt_cursor', 400],
  ['invalid_version', 400], ['version_conflict', 409], ['operation_id_conflict', 409], ['operation_unapplied', 409],
]);

function result(status: number, data: ApiData | null, error: string | null, account?: string) {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (account) headers.set(ACCOUNT, account);
  return Response.json({ success: error === null, data, error }, { status, headers });
}

function failure(error: unknown, c: Context<Api>) {
  const account = c.get('account');
  if (error instanceof BusinessError) return result(422, null, error.code, account);
  if (error instanceof LogError) {
    const status = LOG_STATUS.get(error.code);
    const bindingError = error.code === 'owner_binding_conflict' || error.code === 'owner_verification_required';
    if (status !== undefined) {
      return result(status, null, error.code, account ?? (bindingError ? c.get('siteAccount') : undefined));
    }
  }
  const code = error instanceof CorruptStateError || error instanceof StorageError ? error.code : 'internal_error';
  console.error('Switchlog API', code);
  return result(error instanceof StorageError ? 503 : 500, null, code, account);
}

async function accountOf(owner: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(owner));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const identify: MiddlewareHandler<Api> = async (c, next) => {
  try {
    const id = siteUserId.safeParse(c.req.header(SITE_USER_ID));
    if (!id.success) return result(401, null, 'unauthenticated');
    const siteAccount = await accountOf('switchlog:site-user:' + id.data);
    c.set('siteAccount', siteAccount);
    const { log, verifiedTransfer } = c.env;
    const transfer = verifiedTransfer === undefined ? null : ownerTransfer.parse(JSON.parse(verifiedTransfer));
    const email = z.email().safeParse(c.req.header(VISITOR_EMAIL));
    const identity = await log.identify(siteAccount, email.success ? email.data : null,
      transfer?.account === siteAccount ? transfer.legacyOwner : null);
    // 引き継いだ端末の保留中の操作IDと表示設定は、旧来のキーで照合できる。
    c.set('account', identity.owner === siteAccount ? siteAccount : await accountOf(identity.owner));
    c.set('identity', identity);
    await next();
  } catch (error) {
    return failure(error, c);
  }
};

const rejectQuery: MiddlewareHandler<Api> = async (c, next) => {
  if (new URL(c.req.url).search) return result(400, null, 'invalid_request', c.get('account'));
  await next();
};

async function readLimitedJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return BODY_TOO_LARGE;
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for await (const chunk of request.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BODY_BYTES) return BODY_TOO_LARGE;
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function write<T>(schema: z.ZodType<T>,
  perform: (log: Log, identity: Identity, input: T) => Promise<ApiData>): Handler<Api> {
  return async c => {
    const account = c.get('account');
    const request = c.req.raw;
    if (request.headers.get(ACCOUNT) !== account) return result(412, null, 'account_changed');
    const mediaType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (request.headers.get('Origin') !== new URL(request.url).origin || mediaType !== 'application/json') {
      return result(400, null, 'invalid_request', account);
    }
    let input: unknown;
    try {
      input = await readLimitedJson(request);
    } catch {
      return result(400, null, 'invalid_request', account);
    }
    if (input === BODY_TOO_LARGE) return result(413, null, 'input_too_large', account);
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      if (parsed.error.issues.some(issue => issue.code === 'too_big')) return result(413, null, 'input_too_large', account);
      return result(400, null, 'invalid_request', account);
    }
    return result(200, await perform(c.env.log, c.get('identity'), parsed.data), null, account);
  };
}

// 公開URLを完全一致で扱い、パーセント符号化した別のパスを本人確認に通さない。
const app = new Hono<Api>({ getPath: request => new URL(request.url).pathname });
const paths = [STATE, OPERATIONS, RESOLVE];
for (const path of paths) app.use(path, identify);
app.get(STATE, rejectQuery, async c => result(200, await c.env.log.read(c.get('identity').owner), null, c.get('account')));
app.post(OPERATIONS, rejectQuery, write(command, (log, { owner, bound }, input) => log.execute(owner, input, !bound)));
app.post(RESOLVE, rejectQuery, write(resolution, async (log, { owner, bound }, input) => ({
  outcome: await log.resolve(owner, input.opId, !bound),
})));
for (const path of paths) app.all(path, c => result(405, null, 'method_not_allowed', c.get('account')));
app.notFound(() => result(404, null, 'not_found'));
app.onError(failure);

/** Sitesが発行した訪問者ヘッダーを受け取る入口に接続する。 */
export function makeHandler(log: Log, verifiedTransfer?: string): (request: Request) => Promise<Response> {
  return async request => {
    // HonoはHEADをGETに回して本文を除く。直接呼ぶ端末にも、本人確認後の405とエラー本文を返す。
    const routed = request.method === 'HEAD' ? new Request(request, { method: 'OPTIONS' }) : request;
    return app.fetch(routed, { log, verifiedTransfer });
  };
}
