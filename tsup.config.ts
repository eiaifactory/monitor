import { defineConfig } from 'tsup';

// Cada entrada sale entera en su archivo (sin chunks compartidos): el navegador y el uso se miden
// solos contra su presupuesto gzip (`scripts/tamano.mjs`), y Deno importa un único archivo.
export default defineConfig({
  entry: { browser: 'src/browser/index.ts', deno: 'src/deno/index.ts', uso: 'src/uso/index.ts' },
  format: 'esm',
  platform: 'neutral',
  target: 'es2020',
  splitting: false,
  minify: true,
  dts: true,
  clean: true,
});
