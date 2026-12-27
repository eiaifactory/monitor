// Cada test arranca con una entrada de uso nueva (`vi.resetModules`), un `fetch` falso que contesta
// como `monitor-uso` y el reloj en la mano. Los listeners que instala cada instancia se sacan al
// terminar: si no, un `pagehide` de un test le llegaría también a las instancias de los anteriores.

import { afterEach, beforeEach, vi, type Mock } from 'vitest';
import type { EventoUso } from '../../src/uso/contrato';

export const CLAVE = 'eiai_mon_dev_' + 'a'.repeat(32);
export const URL_PRUEBA = 'https://finance.test/functions/v1/monitor-uso';
export const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
export const RELEASE = 'a1b2c3d';
export const USUARIO = { id: '7c1e0000-0000-4000-8000-0000000000a9', rol: 'cajero' };
export const MIN = 60_000;

type Uso = typeof import('../../src/uso/index');

export let fetchMock: Mock<(url: string, init: RequestInit) => Promise<Response>>;
const instalados: Array<[EventTarget, string, EventListenerOrEventListenerObject]> = [];

/** El 202 de `monitor-uso`, con lo que se le pise. */
export function aceptado(extra: Record<string, unknown> = {}) {
  return responder(202, JSON.stringify({ recibidos: 1, duplicados: 0, rechazados: [], activa: true, mapa: 'ok', ...extra }));
}

export function responder(status: number, cuerpo = '{}', headers?: Record<string, string>) {
  return () => Promise.resolve(new Response(cuerpo, { status, headers }));
}

/** El cuerpo de cada POST, en orden. */
export function cuerpos(): Record<string, unknown>[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string));
}

/** Los eventos de cada POST de eventos, en orden (los del mapa no cuentan). */
export function lotes(): EventoUso[][] {
  return cuerpos()
    .filter((c) => 'eventos' in c)
    .map((c) => c.eventos as EventoUso[]);
}

export const eventos = (): EventoUso[] => lotes().flat();
export const tipos = (): string[] => eventos().map((e) => e.tipo);

export async function cargarUso(): Promise<Uso> {
  vi.resetModules();
  return import('../../src/uso/index');
}

/** Iniciada con clave y, salvo que se pase `null`, con un usuario. */
export async function iniciado(
  opciones: Partial<Parameters<Uso['initUso']>[0]> = {},
  usuario: Parameters<Uso['setUsuarioUso']>[0] | null = USUARIO,
): Promise<Uso> {
  const uso = await cargarUso();
  uso.initUso({ clave: CLAVE, url: URL_PRUEBA, release: RELEASE, ...opciones });
  if (usuario) uso.setUsuarioUso(usuario);
  return uso;
}

/** Como el navegador al pasar la pestaña a segundo plano. */
export function ocultar(): void {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
  } finally {
    delete (document as { visibilityState?: string }).visibilityState;
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  localStorage.clear();
  fetchMock = vi.fn(aceptado());
  vi.stubGlobal('fetch', fetchMock);
  for (const t of [window, document] as EventTarget[]) {
    const original = t.addEventListener.bind(t);
    vi.spyOn(t, 'addEventListener').mockImplementation((tipo, fn, o) => {
      if (fn) instalados.push([t, tipo, fn]);
      original(tipo, fn, o);
    });
  }
});

afterEach(() => {
  for (const [t, tipo, fn] of instalados.splice(0)) t.removeEventListener(tipo, fn);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
