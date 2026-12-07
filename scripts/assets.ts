import { constants } from 'node:fs';
import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BuildOptions } from 'esbuild';
import { build } from 'esbuild';

const hosting = '.openai/hosting.json';
const staticAssets = [
  'index.html', 'manifest.webmanifest', 'style.css', '_headers', 'apple-touch-icon.png',
  'icons/switchlog.svg', 'icons/switchlog-192.png', 'icons/switchlog-512.png',
];

export const browserBuild = {
  entryPoints: [
    ...['start', 'app', 'session', 'editor'].map(name => ({ in: `web/${name}.ts`, out: name })),
    ...['tracking', 'content', 'history', 'day'].map(name => ({ in: `time-tracking/domain/${name}.ts`, out: `domain/${name}` })),
  ],
  outdir: 'dist/client', outExtension: { '.js': '.mjs' }, chunkNames: 'chunks/[name]-[hash]',
  bundle: true, splitting: true, format: 'esm', platform: 'browser', target: 'es2022',
} satisfies BuildOptions;

async function buildAssets() {
  try {
    await copyFile('.openai/hosting.example.json', hosting, constants.COPYFILE_EXCL);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
  }

  await rm('dist/client', { recursive: true, force: true });
  await mkdir('dist/client/icons', { recursive: true });
  await mkdir('dist/.openai', { recursive: true });
  for (const asset of staticAssets) await copyFile(join('web', asset), join('dist/client', asset));
  await cp(hosting, 'dist/.openai/hosting.json');
  await build(browserBuild);
  await build({
    entryPoints: ['worker.ts'], outfile: 'dist/server/index.js',
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await buildAssets();
