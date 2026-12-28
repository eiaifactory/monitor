import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Un lookbehind no existe en Safari < 16.4. Escrito como literal es un error de sintaxis, y si el
 * build del cliente lo pasa a `new RegExp`, lanza al usarse: el SDK se lo traga y el error no sale.
 * Node sí lo entiende, así que ningún otro test se entera.
 */
describe('navegadores viejos', () => {
  const fuentes = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));

  it('ninguna regex del SDK usa lookbehind', () => {
    expect(fuentes.length).toBeGreaterThan(5);
    expect(fuentes.filter((f) => /\(\?<[=!]/.test(readFileSync(join('src', f), 'utf8')))).toEqual([]);
  });
});
