// La entrada de uso: qué pantallas se abren y qué filtros se ven y se tocan, a `monitor-uso` de
// finance, separado de los errores. Manda la misma regla que en la entrada de errores: invisible
// para el usuario final.
//
// Cada función pública arma un evento chico (etiquetas cortadas a su tope), lo deja en memoria y
// retorna: nada de red ni de `localStorage` en el mismo tick. El storage (sesión y dispositivo),
// el filtro de `@`, las muestras repetidas y el envío pasan juntos más tarde, en un timer: a los
// 30 s, al juntar 20, o al irse de la página. Nada de acá lanza ni se muestra, y si finance no
// contesta el sistema del cliente anda igual: el uso se puede perder, la pantalla nunca.
//
// El bundle tiene presupuesto propio (2112 B gzip, `scripts/tamano.mjs`): por eso los números van en
// `const enum`, que el build reemplaza por su valor.

import { postear, type Resultado } from '../core/envio';
import { nuevoId } from '../core/id';
import { TopeUso, URL_USO, type EventoUso, type TipoUso } from './contrato';

export type { EventoUso, TipoUso };

export interface OpcionesUso {
  /** La clave del Monitor del ambiente (`VITE_MONITOR_CLAVE`). Sin clave, el SDK no hace nada. */
  clave?: string;
  /** Por defecto, `monitor-uso` de finance. */
  url?: string;
  /** El sha corto del build. Va en cada evento y con el mapa. */
  release?: string;
  /**
   * Carga el mapa del sistema (secciones, pantallas y acciones), por ejemplo
   * `() => import('./lib/uso/mapa.json').then((m) => m.default)`. Se llama sólo cuando finance
   * contesta que le falta (`mapa: 'falta'`), y una sola vez por carga de la página.
   */
  mapa?: () => Promise<unknown>;
  /** Loguea a `console.debug` lo que hace. Para integrar, nunca en producción. */
  debug?: boolean;
}

export interface UsuarioUso {
  /** Un id opaco (uuid), nunca un email: con `@`, no se anota nada. */
  id: string;
  rol?: string;
}

const enum Ms {
  /** Sin actividad por más que esto, la próxima arranca una sesión nueva. */
  Sesion = 30 * 60_000,
  /** Una visita igual a la anterior dentro de esto no viaja: el doble efecto de React StrictMode. */
  Repetida = 2000,
  /** Cada cuánto sale lo que se juntó. */
  Envio = 30_000,
  Timeout = 3000,
  /** Red caída o 5xx: un reintento, tras esto. */
  Reintento = 2000,
  /** Lo más que se espera un `Retry-After` antes del único reintento. */
  MaxCuota = 60_000,
}

const enum Tope {
  /** Al juntar esto, sale sin esperar los 30 s. */
  AlJuntar = 20,
  /** De lo que espera salir. Lo que sobra, lo más viejo, se pierde. */
  Cola = 200,
}

const K_SESION = 'eiai_uso_sesion';
/** La misma llave que la entrada de errores: el dispositivo es uno solo. */
const K_DISPOSITIVO = 'eiai_monitor_dispositivo';

interface Config extends OpcionesUso {
  clave: string;
  url: string;
}

/**
 * La sesión guardada en `eiai_uso_sesion`: id, última actividad (ms) y de qué usuario es. Con el
 * usuario, la persona que entra en la caja que dejó otra arranca su propia sesión.
 */
interface Sesion {
  id: string;
  t: number;
  u: string;
}

let iniciado = false;
let cfg: Config | undefined;
let usuario: UsuarioUso | undefined;
/** La última pantalla visitada; `t` es cuándo se anotó (0: no se anotó, faltaba el usuario). */
let actual: { p?: string; s?: string; t: number } = { t: 0 };
/** Lo anotado que espera salir: cuándo (ms) y el evento, sin sesión ni dispositivo todavía. */
let cola: Array<[number, EventoUso]> = [];
/** Las muestras ya anotadas: sesión, pantalla y nombre. */
const vistas = new Set<string>();
let dispositivo: string | null | undefined;
/** La sesión de esta carga, por si el storage está bloqueado: sin ella, cada envío sería una entrada. */
let sesion: Sesion | undefined;
let apagado = false;
let mapaPedido = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function log(...a: unknown[]): void {
  try {
    if (cfg?.debug) console.debug('[monitor/uso]', ...a);
  } catch {
    // un console roto no es asunto nuestro
  }
}

function leer(k: string): string | null | undefined {
  try {
    return localStorage.getItem(k);
  } catch {
    // storage bloqueado (modo privado, política del navegador): se sigue sin lo guardado
  }
}

function escribir(k: string, v: string): void {
  try {
    localStorage.setItem(k, v);
  } catch {
    // storage bloqueado o lleno: la sesión y el dispositivo siguen en memoria por esta carga
  }
}

const corte = (v: unknown, n: number) => (typeof v === 'string' && v ? v.slice(0, n) : undefined);

/** Una vez por página. Sin clave o sin `window` (SSR, Deno, tests), no hace nada nunca más. */
export function initUso(o: OpcionesUso): void {
  try {
    if (iniciado) return;
    iniciado = true;
    if (!o?.clave) return;
    // Fuera del navegador no hay `addEventListener` global o no hay `document`: esto lanza, `cfg`
    // no llega a existir y todo lo demás queda en no-op.
    addEventListener('pagehide', alIrse);
    // En el celular el sistema mata pestañas en segundo plano sin `pagehide`: ocultarse es el último aviso.
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && alIrse());
    cfg = { ...o, url: o.url || URL_USO } as Config;
  } catch {
    // Regla 0: si no se pudo instalar, el uso no se mide y el sistema anda igual
  }
}

/**
 * Quién usa el sistema. Sin usuario no se anota nada. Si la visita llegó antes que el usuario (la
 * ruta se dibujó antes de que resolviera la sesión), o cambió la persona en la misma pantalla, esa
 * pantalla se anota ahora.
 */
export function setUsuarioUso(u: UsuarioUso): void {
  try {
    const otro = u?.id !== usuario?.id;
    usuario = u;
    if (otro && actual.p && anotar('visita')) actual.t = Date.now();
  } catch {
    // Regla 0: un usuario raro (un getter que lanza) deja el uso sin anotar, nunca la pantalla rota
  }
}

export function limpiarUsuarioUso(): void {
  usuario = undefined;
}

/** Se abrió una pantalla: el patrón de la ruta (`/clientes/:id`), nunca la URL con ids o query. */
export function visita(pantalla: string, pestana?: string): void {
  try {
    const t = Date.now();
    if (pantalla === actual.p && pestana === actual.s && t - actual.t < Ms.Repetida) return;
    actual = { p: pantalla, s: pestana, t: 0 };
    if (anotar('visita')) actual.t = t;
  } catch {
    // Regla 0: la visita se pierde, la pantalla no se entera
  }
}

const anotador = (k: TipoUso) => (nombre: string) => {
  try {
    anotar(k, nombre);
  } catch {
    // Regla 0: el registro se pierde, la pantalla no se entera
  }
};

/** Se dibujó un filtro (su etiqueta). Viaja una vez por sesión, pantalla y nombre. */
export const muestra: (nombre: string) => void = anotador('muestra');
/** Se tocó un filtro. Sólo su etiqueta: el valor elegido o tipeado no viaja nunca. */
export const filtro: (nombre: string) => void = anotador('filtro');
/** Pasó una acción con nombre (`Exportar`, `Registrar pago`). */
export const accion: (nombre: string) => void = anotador('accion');

/** Manda todo lo anotado, ya. Nunca rechaza: `enviar` ataja lo suyo y cada lote, lo suyo. */
export const flushUso = (): Promise<void> => enviar();

/** Sólo memoria y un timer: ni red ni storage en este tick. `true` si quedó anotado. */
function anotar(tipo: TipoUso, nombre?: string): boolean {
  if (!cfg || apagado || !usuario) return false;
  const t = Date.now();
  // `sesion_id` y `dispositivo_id` los completa `enviar`, que es el que lee el storage.
  const n = cola.push([
    t,
    {
      id_externo: nuevoId(),
      tipo,
      ocurrido_at: new Date(t).toISOString(),
      pantalla: corte(actual.p, TopeUso.Pantalla),
      pestana: corte(actual.s, TopeUso.Pestana),
      nombre: corte(nombre, TopeUso.Nombre),
      usuario_id: corte(usuario.id, TopeUso.Id),
      rol: corte(usuario.rol, TopeUso.Id),
      release: cfg.release,
      fuente: 'navegador',
    } as EventoUso,
  ]);
  if (n > Tope.Cola) cola.shift();
  // Un único timer: al juntar 20 sale en el próximo tick; si no, a los 30 s del primero.
  if (n >= Tope.AlJuntar || !timer) {
    clearTimeout(timer);
    timer = setTimeout(enviar, n >= Tope.AlJuntar ? 0 : Ms.Envio);
  }
  return true;
}

function alIrse(): void {
  // `enviar` nunca rechaza: ataja lo suyo y cada lote, lo suyo.
  void enviar(true);
}

/**
 * Lo anotado, ya con dispositivo y sesión, sin lo que no puede viajar y sin muestras repetidas,
 * sale en lotes de hasta 50, todos a la vez. Nunca rechaza.
 */
async function enviar(keepalive?: boolean): Promise<void> {
  const envios: Promise<void>[] = [];
  const lote = cola;
  cola = [];
  clearTimeout(timer);
  timer = undefined;
  if (!lote.length) return;
  try {
    if (!dispositivo) escribir(K_DISPOSITIVO, (dispositivo = leer(K_DISPOSITIVO) || nuevoId()));
    // La guardada manda (otra pestaña pudo moverla); sin storage, la de esta carga.
    let s = sesion;
    try {
      s = JSON.parse(leer(K_SESION) as string) || s;
    } catch {
      // storage bloqueado o lo guardado no se puede leer: sigue la de esta carga, o arranca una
    }
    const eventos: EventoUso[] = [];
    for (const [t, e] of lote) {
      const nueva = !s || t - s.t > Ms.Sesion || s.u !== e.usuario_id;
      e.dispositivo_id = dispositivo;
      e.sesion_id = nueva ? nuevoId() : s!.id;
      // Nunca un email, ni en el usuario ni en ningún texto (tampoco en lo guardado en el
      // storage): ese evento no sale del dispositivo, ni abre sesión.
      if (!e.usuario_id || JSON.stringify(e).includes('@')) {
        continue;
      }
      if (nueva) {
        s = { id: e.sesion_id, t, u: e.usuario_id };
        eventos.push({ ...e, id_externo: nuevoId(), tipo: 'entrada', nombre: undefined });
      }
      s!.t = t;
      if (e.tipo === 'muestra') {
        const vista = `${e.sesion_id} ${e.pantalla} ${e.nombre}`;
        if (vistas.has(vista)) continue;
        vistas.add(vista);
      }
      eventos.push(e);
    }
    if ((sesion = s)) escribir(K_SESION, JSON.stringify(s));
    while (eventos.length) envios.push(subir(eventos.splice(0, TopeUso.Lote), keepalive));
  } catch {
    // Regla 0: lo de esta vuelta se pierde, el sistema sigue
  }
  await Promise.all(envios);
}

/**
 * Un lote, con una sola segunda oportunidad: un 413 lo parte a la mitad, y un 429, la red caída o
 * un 5xx lo reintentan (el 429 tras `Retry-After`, hasta 60 s; lo demás tras 2 s). Si falla de
 * nuevo (también cada mitad), se pierde: es uso, no un error que haya que ver. Si tampoco hubo
 * respuesta la segunda vez, además se calla hasta la próxima carga: no junta nada sin conexión ni
 * le insiste a un finance que todavía no tiene la función. Nunca rechaza.
 */
async function subir(lote: EventoUso[], keepalive?: boolean, segunda?: boolean): Promise<void> {
  try {
    if (apagado) return;
    const [r, mudo] = await post({ eventos: lote }, keepalive);
    if (segunda) {
      // Tampoco contestó la segunda vez: red caída, CORS (la función todavía no existe en ese
      // finance) o 3 s sin respuesta. Se calla hasta la próxima carga, sin insistir.
      if (mudo) apagar();
      return;
    }
    if (r.r === 'partir' && lote.length > 1) {
      const m = lote.length >> 1;
      await subir(lote.slice(0, m), keepalive, true);
      await subir(lote.slice(m), keepalive, true);
    } else if (r.r === 'cuota' || r.r === 'reintentar') {
      await new Promise((fin) => setTimeout(fin, r.r === 'cuota' ? Math.min(r.esperaMs, Ms.MaxCuota) : Ms.Reintento));
      await subir(lote, keepalive, true);
    }
  } catch {
    // Regla 0: `postear` no lanza; esto es por si acaso, para no dejar un rechazo suelto en la página
  }
}

/**
 * Un POST a `monitor-uso`. Del 202 lee si finance apagó el uso de este ambiente (`activa: false`)
 * o si le falta el mapa de esta versión (`mapa: 'falta'`): entonces lo carga y lo manda, una vez.
 */
async function post(body: object, keepalive?: boolean): Promise<[Resultado, boolean]> {
  let respuesta: unknown;
  let estado: unknown;
  const r = await postear({
    url: cfg!.url,
    clave: cfg!.clave,
    body,
    timeoutMs: Ms.Timeout,
    keepalive,
    debug: (status, cuerpo) => {
      log(status, cuerpo);
      estado = status;
      respuesta = cuerpo;
    },
  });
  // 401, o 404: ese finance todavía no tiene `monitor-uso`. Insistir no sirve; hasta la próxima carga.
  if (r.r === 'apagar' || estado === 404) apagar();
  else if (r.r === 'ok') {
    let j: { activa?: unknown; mapa?: unknown } | undefined;
    try {
      j = JSON.parse(respuesta as string);
    } catch {
      // un 202 que no es JSON: finance tomó el lote igual, y no hay freno ni pedido de mapa que leer
    }
    if (j?.activa === false) apagar();
    else if (j?.mapa === 'falta' && cfg!.mapa && !mapaPedido) {
      mapaPedido = true;
      let mapa: unknown;
      try {
        mapa = await cfg!.mapa();
      } catch {
        // El mapa lo carga el sistema del cliente (un `import()` diferido). Si falla, porque un
        // deploy nuevo borró el chunk o se cortó la red, el uso sigue sin mapa y finance lo vuelve
        // a pedir en la próxima carga. No es un error de la pantalla: no se reporta ni se muestra.
      }
      if (mapa) await post({ mapa, release: cfg!.release });
    }
  }
  // Sin status: no hubo respuesta (red, CORS o el plazo).
  return [r, typeof estado != 'number'];
}

/**
 * `401`, `404`, `activa: false` o dos veces sin respuesta: insistir es martillar a finance para nada. Hasta la próxima carga. Con
 * `debug`, el motivo ya se vio en la respuesta.
 */
function apagar(): void {
  apagado = true;
  cola = [];
}
