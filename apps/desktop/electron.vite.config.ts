import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const nodeExternals = [
  'electron',
  /^node:/,
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`),
];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      outDir: resolve(import.meta.dirname, 'out/main'),
      target: 'node22',
      sourcemap: false,
      lib: {
        entry: resolve(import.meta.dirname, 'src/main/index.ts'),
        formats: ['es'],
      },
      rollupOptions: {
        external: nodeExternals,
        output: {
          entryFileNames: 'index.js',
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      isolatedEntries: true,
      outDir: resolve(import.meta.dirname, 'out/preload'),
      target: 'node22',
      sourcemap: false,
      lib: {
        entry: resolve(import.meta.dirname, 'src/preload/index.ts'),
        formats: ['cjs'],
      },
      rollupOptions: {
        external: ['electron'],
        output: {
          entryFileNames: 'index.cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    base: './',
    publicDir: resolve(import.meta.dirname, 'src/renderer/public'),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@takepill/ui': resolve(import.meta.dirname, '../../packages/ui/src'),
      },
    },
    optimizeDeps: {
      exclude: ['sql.js'],
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      outDir: resolve(import.meta.dirname, 'out/renderer'),
      rollupOptions: {
        input: resolve(import.meta.dirname, 'src/renderer/index.html'),
      },
    },
  },
});
