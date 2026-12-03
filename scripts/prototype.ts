import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transform } from 'esbuild';

const check = process.argv[2] === '--check';
const directory = 'docs/prototype';
const entries = ['day-review', 'kit', 'screen-demo', 'screen-report'];

for (const name of entries) {
  const source = join(directory, 'src', name + '.ts');
  const target = join(directory, name + '.js');
  const { code } = await transform(await readFile(source, 'utf8'), {
    loader: 'ts', target: 'es2022', charset: 'utf8', sourcefile: source,
    banner: `// ${source} から生成。再生成には pnpm run build:prototype を使う。`,
  });
  if (check) {
    if (!(await readFile(target)).equals(Buffer.from(code))) {
      throw new Error(`${target} が生成結果と一致しません。`);
    }
  } else {
    await writeFile(target, code);
  }
}
