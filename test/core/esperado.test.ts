import { describe, expect, it } from 'vitest';
import { deExtension, esEsperado, ignorado } from '../../src/core/esperado';

describe('esEsperado', () => {
  it('el RAISE de negocio (PT4xx) es esperado; un error de base, no', () => {
    expect(esEsperado({ code: 'PT402', message: 'Sin stock', details: null, hint: null })).toBe(true);
    expect(esEsperado({ code: '23505', message: 'duplicate key', details: null, hint: null })).toBe(false);
    expect(esEsperado({ code: 'PGRST116', message: 'JSON object requested', details: null, hint: null })).toBe(false);
  });

  it('AbortError es esperado', () => {
    expect(esEsperado(new DOMException('aborted', 'AbortError'))).toBe(true);
  });

  it('401/403 de auth son esperados, en cualquiera de las formas de Supabase', () => {
    expect(esEsperado({ status: 401, message: 'JWT expired' })).toBe(true);
    expect(esEsperado({ name: 'FunctionsHttpError', context: { status: 403 } })).toBe(true);
    expect(esEsperado({ name: 'AuthApiError', status: 400, code: 'invalid_credentials' })).toBe(true);
  });

  it('un 5xx, un Auth 5xx o un TypeError no son esperados', () => {
    expect(esEsperado({ name: 'FunctionsHttpError', context: { status: 502 } })).toBe(false);
    expect(esEsperado({ name: 'AuthRetryableFetchError', status: 503 })).toBe(false);
    expect(esEsperado(new TypeError('x is undefined'))).toBe(false);
  });

  it('nunca lanza', () => {
    for (const v of [null, undefined, 'x', 1, Symbol('s'), new Proxy({}, { get() { throw new Error('no'); } })]) {
      expect(esEsperado(v)).toBe(false);
    }
  });
});

describe('deExtension', () => {
  it('todas las URLs del stack son de una extensión, en cada navegador', () => {
    expect(
      deExtension(`TypeError: Cannot read properties of undefined (reading 'M_ID')
    at M (chrome-extension://nimlmejbmnecnaghgmbahmbaddhjbecg/executors/200.js:1:761)
    at u (chrome-extension://nimlmejbmnecnaghgmbahmbaddhjbecg/executors/200.js:1:1442)`),
    ).toBe(true);
    expect(deExtension('leer@moz-extension://2f1e0000-0000-0000-0000-000000000001/content.js:4:2')).toBe(true);
    expect(deExtension('leer@safari-web-extension://ABCD/content.js:4:2')).toBe(true);
    expect(deExtension('at chrome-extension://nimlmejbmnecnaghgmbahmbaddhjbecg/executors/200.js:1:761')).toBe(true);
  });

  it('una URL que no es de extensión alcanza para reportarlo', () => {
    expect(
      deExtension(`TypeError: x is undefined
    at cobrar (https://hub.fretcl.test/assets/Caja-1a2b3c.js:1:200)
    at window.fetch (chrome-extension://abcdefghijabcdefghijabcdefghijab/inject.js:3:10)`),
    ).toBe(false);
    expect(deExtension('at https://hub.fretcl.test/assets/index-9f8e.js:1:5')).toBe(false);
  });

  it('sin stack o sin URLs no hay prueba: se reporta', () => {
    expect(deExtension(undefined)).toBe(false);
    expect(deExtension('')).toBe(false);
    expect(deExtension('TypeError: x is undefined\n    at <anonymous>')).toBe(false);
  });
});

describe('ignorado', () => {
  it('texto contenido o regex; una regex con /g no alterna', () => {
    const ignorar = ['Failed to fetch dynamically imported module', /ResizeObserver loop/g];
    expect(ignorado('TypeError: Failed to fetch dynamically imported module: /assets/x.js', ignorar)).toBe(true);
    for (let i = 0; i < 3; i++) expect(ignorado('ResizeObserver loop limit exceeded', ignorar)).toBe(true);
    expect(ignorado('x is undefined', ignorar)).toBe(false);
  });
});
