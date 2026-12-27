// Regla 0, también para el uso: invisible para el usuario final. Ninguna función pública toca la
// red ni el storage en el mismo tick, ninguna lanza, nada se loguea sin `debug`, y si el storage o
// la red fallan el sistema del cliente anda igual.

import { describe, expect, it, vi } from 'vitest';
import { MIN, USUARIO, cargarUso, eventos, fetchMock, iniciado, tipos } from './ayuda';

function storageEspiado(orden: string[]) {
  const datos = new Map<string, string>();
  return {
    getItem: vi.fn((k: string) => (orden.push('storage'), datos.get(k) ?? null)),
    setItem: vi.fn((k: string, v: string) => (orden.push('storage'), void datos.set(k, v))),
    removeItem: vi.fn(),
    clear: vi.fn(),
    key: vi.fn(),
    length: 0,
  };
}

/** Un storage que lanza en todo, como Chrome con las cookies bloqueadas (`SecurityError`). */
const storageBloqueado = () => ({
  getItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
});

describe('en el mismo tick', () => {
  it('ninguna función pública toca el storage ni la red: todo pasa después, y en ese orden', async () => {
    const orden: string[] = [];
    vi.stubGlobal('localStorage', storageEspiado(orden));
    fetchMock.mockImplementation(() => (orden.push('fetch'), Promise.resolve(new Response('{}', { status: 202 }))));
    const uso = await iniciado();
    uso.visita('/ventas', 'resumen');
    uso.muestra('Estado');
    uso.filtro('Estado');
    uso.accion('Exportar');
    uso.limpiarUsuarioUso();
    uso.setUsuarioUso(USUARIO);
    expect(orden).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(orden[0]).toBe('storage');
    expect(orden).toContain('fetch');
    expect(orden.indexOf('fetch')).toBeGreaterThan(orden.lastIndexOf('storage'));
  });

  it('cada llamada sólo agrega a memoria: un único timer para todo lo anotado', async () => {
    const uso = await iniciado();
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const stringify = vi.spyOn(JSON, 'stringify');
    for (let i = 0; i < 10; i++) uso.muestra(`f${i}`);
    expect(stringify).not.toHaveBeenCalled();
    expect(timeout.mock.calls).toEqual([[expect.any(Function), 30_000]]);
  });
});

describe('nunca lanza, nunca se nota', () => {
  it('con el storage bloqueado manda igual, y la sesión sigue en memoria (no es una entrada por envío)', async () => {
    vi.stubGlobal('localStorage', storageBloqueado());
    const uso = await iniciado();
    uso.visita('/ventas');
    await expect(uso.flushUso()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    uso.visita('/caja');
    await uso.flushUso();
    expect(tipos()).toEqual(['entrada', 'visita', 'visita']);
    expect(eventos()[0].dispositivo_id).toBe(eventos()[2].dispositivo_id);
  });

  it('con fetch roto (lanza sin promesa) o sin fetch, flushUso resuelve igual', async () => {
    fetchMock.mockImplementation(() => {
      throw new TypeError('fetch roto');
    });
    let uso = await iniciado();
    uso.visita('/ventas');
    const p = uso.flushUso();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toBeUndefined();

    vi.stubGlobal('fetch', undefined);
    uso = await iniciado();
    uso.visita('/ventas');
    const q = uso.flushUso();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(q).resolves.toBeUndefined();
  });

  it('entradas raras de la app (undefined, números, un usuario con un getter que lanza) no lanzan', async () => {
    const uso = await iniciado();
    const raro = Object.defineProperty({}, 'id', {
      get() {
        throw new Error('getter roto');
      },
    }) as { id: string };
    expect(() => {
      uso.visita(undefined as unknown as string);
      uso.visita(42 as unknown as string, {} as unknown as string);
      uso.muestra(null as unknown as string);
      uso.filtro({} as unknown as string);
      uso.accion(undefined as unknown as string);
      uso.setUsuarioUso(undefined as unknown as typeof USUARIO);
      uso.setUsuarioUso(raro);
      uso.accion('Exportar');
      uso.initUso(undefined as never);
    }).not.toThrow();
    await expect(uso.flushUso()).resolves.toBeUndefined();
  });

  it('sin debug no escribe en la consola, pase lo que pase', async () => {
    const consola = ['debug', 'log', 'info', 'warn', 'error'].map((m) => vi.spyOn(console, m as 'log'));
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{"error":"clave_invalida"}', { status: 401 })));
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    for (const c of consola) expect(c).not.toHaveBeenCalled();
  });

  it('con un 404 o sin respuesta (CORS, red): ni consola, ni rechazos sueltos que el Monitor tome como error', async () => {
    const consola = ['debug', 'log', 'info', 'warn', 'error'].map((m) => vi.spyOn(console, m as 'log'));
    const sueltos: unknown[] = [];
    const anotar = (e: PromiseRejectionEvent) => sueltos.push(e.reason);
    window.addEventListener('unhandledrejection', anotar);
    try {
      for (const responde of [
        () => Promise.resolve(new Response('{"message":"Requested function was not found"}', { status: 404 })),
        () => Promise.reject(new TypeError('Failed to fetch')),
      ]) {
        fetchMock.mockImplementation(responde);
        const uso = await iniciado();
        uso.visita('/ventas');
        const flush = uso.flushUso();
        await vi.advanceTimersByTimeAsync(2000);
        await flush;
        uso.visita('/caja');
        await uso.flushUso();
      }
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      window.removeEventListener('unhandledrejection', anotar);
    }
    for (const c of consola) expect(c).not.toHaveBeenCalled();
    expect(sueltos).toEqual([]);
  });

  it('con debug, cada respuesta va a console.debug', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const uso = await iniciado({ debug: true });
    uso.visita('/ventas');
    await uso.flushUso();
    expect(debug).toHaveBeenCalledWith('[monitor/uso]', 202, expect.stringContaining('"activa":true'));
  });

  it('importarlo no instala nada ni toca la red: sólo initUso lo prende', async () => {
    await cargarUso();
    expect(window.addEventListener).not.toHaveBeenCalled();
    expect(document.addEventListener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
