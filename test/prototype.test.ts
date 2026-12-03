import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const generator = resolve('scripts/prototype.ts');

/** @see ../docs/testing/perspectives/scripts/prototype-test.md */
// Case: TC-003, TC-004
test('モック4本を再生成し、不一致の比較で手元のファイルを保つ', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'switchlog-mock-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'docs/prototype');
  await cp('docs/prototype/src', join(dir, 'src'), { recursive: true });
  await run(process.execPath, [generator], { cwd });
  for (const file of ['day-review.js', 'kit.js', 'screen-demo.js', 'screen-report.js']) {
    assert.deepEqual(await readFile(join(dir, file)), await readFile(join('docs/prototype', file)), file);
  }
  await run(process.execPath, [generator, '--check'], { cwd });
  const file = join(dir, 'screen-demo.js');
  const changed = '// 比較用の変更\n';
  await writeFile(file, changed);
  await assert.rejects(run(process.execPath, [generator, '--check'], { cwd }), {
    code: 1, stderr: /docs\/prototype\/screen-demo\.js が生成結果と一致しません/u,
  });
  assert.equal(await readFile(file, 'utf8'), changed);
});
