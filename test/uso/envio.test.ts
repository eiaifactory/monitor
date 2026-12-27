import { describe, expect, it, vi } from 'vitest';
import {
  CLAVE,
  MIN,
  RELEASE,
  URL_PRUEBA,
  aceptado,
  cuerpos,
  eventos,
  fetchMock,
  iniciado,
  lotes,
  ocultar,
  responder,
  tipos,
} from './ayuda';

const acciones = (uso: Awaited<ReturnType<typeof iniciado>>, n: number, prefijo = 'a') => {
  for (let i = 0; i < n; i++) uso.accion(`${prefijo}${i}`);
};

describe('cuándo sale', () => {
  it('a los 30 s de lo primero que se anotó, a monitor-uso con la clave en el header', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    await vi.advanceTimersByTimeAsync(10_000);
    uso.accion('Exportar'); // no corre el reloj
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_PRUEBA);
    expect(url).not.toContain('eiai_mon');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${CLAVE}`);
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(init.keepalive).toBe(false);
    expect(Object.keys(cuerpos()[0])).toEqual(['eventos']);
    expect(tipos()).toEqual(['entrada', 'visita', 'accion']);
  });

  it('o al juntar 20, en el tick siguiente', async () => {
    const uso = await iniciado();
    acciones(uso, 19);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    uso.accion('a19');
    expect(fetchMock).not.toHaveBeenCalled(); // nunca en el mismo tick
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lotes()[0]).toHaveLength(21); // con la entrada
  });

  it('lotes de hasta 50, que salen todos', async () => {
    const uso = await iniciado();
    acciones(uso, 120);
    await vi.advanceTimersByTimeAsync(0);
    expect(lotes().map((l) => l.length)).toEqual([50, 50, 21]);
    expect(eventos().filter((e) => e.tipo === 'accion').map((e) => e.nombre)).toEqual(
      Array.from({ length: 120 }, (_, i) => `a${i}`),
    );
  });

  it('tope de 200 esperando: se pierde lo más viejo', async () => {
    const uso = await iniciado();
    acciones(uso, 250);
    await vi.advanceTimersByTimeAsync(0);
    const nombres = eventos().filter((e) => e.tipo === 'accion').map((e) => e.nombre);
    expect(nombres).toHaveLength(200);
    expect(nombres[0]).toBe('a50');
  });

  it('pagehide: sale ya, con keepalive, sin esperar los 30 s', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    window.dispatchEvent(new Event('pagehide'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    expect(tipos()).toEqual(['entrada', 'visita']);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('pasar a segundo plano hace lo mismo; volver a primer plano, nada', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    document.dispatchEvent(new Event('visibilitychange')); // visible
    expect(fetchMock).not.toHaveBeenCalled();
    ocultar();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  it('sin nada anotado, ni flush ni irse tocan la red o el storage', async () => {
    const uso = await iniciado();
    await uso.flushUso();
    window.dispatchEvent(new Event('pagehide'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
});

describe('qué hace con cada respuesta de monitor-uso', () => {
  it('202 con activa:false: deja de mandar y tira lo que tenía, hasta la próxima carga', async () => {
    fetchMock.mockImplementation(aceptado({ activa: false }));
    let uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    uso.visita('/caja');
    uso.accion('Exportar');
    await uso.flushUso();
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // La próxima carga vuelve a preguntar.
    fetchMock.mockImplementation(aceptado());
    uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("202 con mapa:'falta': carga el mapa una vez y lo manda una vez, con el release", async () => {
    fetchMock.mockImplementation(aceptado({ mapa: 'falta' }));
    const mapa = { version: 1, release: RELEASE, secciones: [{ nombre: 'Ventas', pantallas: [{ ruta: '/ventas', etiqueta: 'Ventas' }] }] };
    const cargar = vi.fn(async () => mapa);
    const uso = await iniciado({ mapa: cargar });
    expect(cargar).not.toHaveBeenCalled(); // sólo si finance lo pide
    uso.visita('/ventas');
    await uso.flushUso();
    uso.visita('/caja');
    await uso.flushUso();
    acciones(uso, 60); // dos lotes a la vez, los dos con 'falta'
    await uso.flushUso();
    expect(cargar).toHaveBeenCalledTimes(1);
    const deMapa = cuerpos().filter((c) => 'mapa' in c);
    expect(deMapa).toEqual([{ mapa, release: RELEASE }]);
    expect(Object.keys(deMapa[0])).toEqual(['mapa', 'release']);
    expect('mapa' in cuerpos()[1]).toBe(true); // sale después del primer lote
  });

  it("mapa:'falta' sin cargador, nada; con un cargador que falla, el uso sigue y no reintenta", async () => {
    fetchMock.mockImplementation(aceptado({ mapa: 'falta' }));
    let uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    expect(cuerpos().filter((c) => 'mapa' in c)).toEqual([]);

    const cargar = vi.fn(async () => {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/mapa-1a2b3c.js');
    });
    uso = await iniciado({ mapa: cargar });
    uso.visita('/ventas');
    await expect(uso.flushUso()).resolves.toBeUndefined();
    uso.visita('/caja');
    await uso.flushUso();
    expect(cargar).toHaveBeenCalledTimes(1);
    expect(cuerpos().filter((c) => 'mapa' in c)).toEqual([]);
    expect(lotes()).toHaveLength(3);
  });

  it('401: se apaga hasta la próxima carga', async () => {
    fetchMock.mockImplementation(responder(401, '{"error":"clave_invalida"}'));
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    uso.visita('/caja');
    await uso.flushUso();
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('429: espera Retry-After y reintenta una vez el mismo lote', async () => {
    fetchMock.mockImplementationOnce(responder(429, '{"error":"cuota_excedida"}', { 'Retry-After': '7' }));
    const uso = await iniciado();
    uso.visita('/ventas');
    const flush = uso.flushUso();
    await vi.advanceTimersByTimeAsync(6999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush;
    expect(lotes()[1]).toEqual(lotes()[0]); // los mismos id_externo: finance los cuenta una vez
  });

  it('429: Retry-After hasta 60 s; si vuelve a dar 429, el lote se pierde', async () => {
    fetchMock.mockImplementation(responder(429, '{"error":"cuota_excedida"}', { 'Retry-After': '300' }));
    const uso = await iniciado();
    uso.visita('/ventas');
    const flush = uso.flushUso();
    await vi.advanceTimersByTimeAsync(MIN - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush;
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('413: parte el lote a la mitad una vez', async () => {
    fetchMock.mockImplementation((_u, init) => {
      const n = JSON.parse(init.body as string).eventos.length;
      return Promise.resolve(new Response('{}', { status: n > 20 ? 413 : 202 }));
    });
    const uso = await iniciado();
    acciones(uso, 30);
    await uso.flushUso();
    expect(lotes().map((l) => l.length)).toEqual([31, 15, 16]);
    expect(lotes().slice(1).flat()).toEqual(lotes()[0]);
  });

  it('413 otra vez en la mitad: esa mitad se pierde, no se sigue partiendo', async () => {
    fetchMock.mockImplementation((_u, init) => {
      const n = JSON.parse(init.body as string).eventos.length;
      return Promise.resolve(new Response('{}', { status: n > 10 ? 413 : 202 }));
    });
    const uso = await iniciado();
    acciones(uso, 30);
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(lotes().map((l) => l.length)).toEqual([31, 15, 16]);
  });

  it('5xx: un reintento a los 2 s, y después el lote se pierde (no vuelve con el siguiente)', async () => {
    fetchMock.mockImplementation(responder(503));
    const uso = await iniciado();
    uso.visita('/ventas');
    const flush = uso.flushUso();
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush;
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockImplementation(aceptado());
    uso.accion('Exportar');
    await uso.flushUso();
    expect(lotes()[lotes().length - 1].map((e) => e.tipo)).toEqual(['accion']);
  });

  it('red caída o CORS (sin respuesta): un reintento a los 2 s y, si tampoco contesta, se calla hasta la próxima carga', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    const uso = await iniciado();
    uso.visita('/ventas');
    const flush = uso.flushUso();
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush;

    // Lo que se anote después no se junta ni sale, aunque vuelva la red.
    fetchMock.mockImplementation(aceptado());
    uso.visita('/caja');
    uso.accion('Exportar');
    await uso.flushUso();
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('red caída una sola vez: el reintento sale y el uso sigue', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    fetchMock.mockImplementation(aceptado());
    const uso = await iniciado();
    uso.visita('/ventas');
    const flush = uso.flushUso();
    await vi.advanceTimersByTimeAsync(2000);
    await flush;
    uso.accion('Exportar');
    await uso.flushUso();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('404 (ese finance todavía no tiene monitor-uso): se calla hasta la próxima carga, sin reintentar', async () => {
    fetchMock.mockImplementation(responder(404, '{"code":"NOT_FOUND","message":"Requested function was not found"}'));
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    uso.visita('/caja');
    await uso.flushUso();
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sin respuesta en 3 s: corta (aborta el fetch) y reintenta a los 2 s', async () => {
    const colgado = (_u: string, init: RequestInit) =>
      new Promise<Response>((_, rechazar) =>
        init.signal!.addEventListener('abort', () => rechazar(new DOMException('aborted', 'AbortError'))),
      );
    fetchMock.mockImplementationOnce(colgado);
    const uso = await iniciado();
    uso.visita('/ventas');
    const flush = uso.flushUso();
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush;
    expect(lotes()[1]).toEqual(lotes()[0]);
  });

  it('400 (u otro 4xx): el lote se descarta sin reintentar', async () => {
    fetchMock.mockImplementation(responder(400, '{"error":"cuerpo_invalido"}'));
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('un 202 que no es JSON se toma como aceptado', async () => {
    fetchMock.mockImplementation(responder(202, 'ok'));
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    uso.visita('/caja');
    await uso.flushUso();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
