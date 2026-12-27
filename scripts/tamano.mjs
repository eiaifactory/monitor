// Los presupuestos del spec, uno por entrada del navegador. Corre después del build.
// - `dist/browser.js` (errores): ≤ 4,25 KB gzip (D7, 0.1.6).
// - `dist/uso.js` (uso, 0.2.0): ≤ 2112 B gzip (2 KB hasta la 0.2.1, que sumó callarse ante un 404 o sin respuesta). Es otra entrada y otro presupuesto: el uso no le
//   come margen a los errores, ni al revés.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const PRESUPUESTOS = [
  ['dist/browser.js', 4352],
  ['dist/uso.js', 2112],
];

let pasados = 0;
for (const [archivo, presupuesto] of PRESUPUESTOS) {
  const bytes = gzipSync(readFileSync(new URL(`../${archivo}`, import.meta.url)), { level: 9 }).length;
  console.log(`${archivo}: ${bytes} B gzip (presupuesto ${presupuesto} B)`);
  if (bytes > presupuesto) {
    console.error(`${archivo} se pasó del presupuesto por ${bytes - presupuesto} B.`);
    pasados++;
  }
}
if (pasados) process.exit(1);
