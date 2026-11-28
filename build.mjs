/** Сборка main/preload в CJS для Electron и копирование renderer. */
import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';

await mkdir('dist/renderer', { recursive: true });

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'warning',
});

await build({
  entryPoints: ['src/preload.ts'],
  outfile: 'dist/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'warning',
});

await cp('src/renderer', 'dist/renderer', { recursive: true });
console.log('git-desk: собрано в dist/');
