import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '..');
export async function buildWorker(dist: string) {
  const result = await build({
    configFile: false,
    root,
    publicDir: false,
    build: {
      outDir: dist,
      emptyOutDir: false,
      target: 'es2022',
      lib: { entry: resolve(root, 'src/worker.ts'), formats: ['es'], fileName: () => '_worker.js' },
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });

  const bundle = Array.isArray(result) && result.length === 1 ? result[0] : undefined;
  if (!bundle) {
    throw new Error('Pages Worker 构建未返回单个 ESM 输出。');
  }
  const [worker, ...extra] = bundle.output;
  if (!worker || worker.type !== 'chunk' || worker.fileName !== '_worker.js' || extra.length ||
      worker.imports.length || worker.dynamicImports.length) {
    throw new Error('Pages Worker 必须是一个不依赖其他文件的 ESM 模块。');
  }

  // /health is the legacy alias; everything else served by Hono starts with /api/.
  await writeFile(resolve(dist, '_routes.json'), `${JSON.stringify({
    version: 1, include: ['/health', '/api/*'], exclude: [],
  }, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildWorker(resolve(root, 'dist'));
}
