// El contrato HTTP de `monitor-uso` v1, del lado de quien emite.
//
// Es una COPIA de lo que valida finance en `supabase/functions/_shared/monitor/uso.ts` del repo
// eiaifactory/eiaifactory-finance (el contrato está en `docs/historia/PLAN-MONITOR-USO.md`). El
// server es la autoridad: lo que no cumple lo rechaza por evento, nunca el lote entero. Es otro
// endpoint que el de errores (`monitor-ingesta`), con la misma clave.

export const URL_USO = 'https://qoyskdjcjyjxcnhruhni.supabase.co/functions/v1/monitor-uso';

/**
 * Topes, en eventos por POST y en caracteres por campo. El cuerpo entero va hasta 64 KB, y 50
 * eventos de uso pesan unos 20 KB. El SDK corta cada texto antes de mandarlo, sin marca: es una
 * etiqueta, no un stack. `Id` vale para `usuario_id`, `rol`, `sesion_id`, `dispositivo_id` y
 * `release`. Es un `const enum` para que el build ponga los números en su lugar: en el bundle de
 * `./uso` cada byte cuenta (presupuesto de 2 KB gzip).
 */
export const enum TopeUso {
  Lote = 50,
  Pantalla = 200,
  Pestana = 60,
  Nombre = 80,
  Id = 64,
}

/**
 * - `entrada`: empezó una sesión (la primera actividad, o la primera tras 30 min sin actividad).
 * - `visita`: se abrió una pantalla (el patrón de la ruta, `/clientes/:id`) o una pestaña.
 * - `muestra`: se dibujó un filtro; una vez por sesión, pantalla y nombre.
 * - `filtro`: se tocó un filtro. Sólo su nombre, nunca el valor.
 * - `accion`: pasó una acción con nombre (`Exportar`, `Registrar pago`).
 */
export type TipoUso = 'entrada' | 'visita' | 'muestra' | 'filtro' | 'accion';

/** Un evento tal como viaja en `{ "eventos": [ … ] }`. Lo que no se sabe, no se manda. */
export interface EventoUso {
  id_externo: string;
  tipo: TipoUso;
  ocurrido_at: string;
  pantalla?: string;
  pestana?: string;
  nombre?: string;
  usuario_id: string;
  rol?: string;
  sesion_id: string;
  dispositivo_id: string;
  release?: string;
  fuente: 'navegador';
}
