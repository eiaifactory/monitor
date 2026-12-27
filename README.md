# @eiaifactory/monitor

Manda los errores de un sistema de cliente al Monitor de EI AI Factory, sin que el usuario final
lo note. Desde la 0.2.0 también manda **el uso** (qué pantallas se abren y qué filtros se ven y se
tocan), por una entrada aparte: ver [Uso](#uso-020).

Este README **es el contrato**: el SDK es una forma de emitir, pero cualquier cosa que sepa hacer
un `POST` con JSON y una clave emite igual (un `curl` en un workflow, un `net.http_post` desde un
cron, un servicio en otro lenguaje). La definición de la que se copia vive en
[`eiaifactory-finance`](https://github.com/eiaifactory/eiaifactory-finance/blob/main/supabase/functions/_shared/monitor/tipos.ts).

## La regla que manda: invisible para el usuario final

- `capturar()` guarda el error en memoria y retorna (en menos de 1 ms): nada de red ni de
  `localStorage` en el mismo tick. Lo demás corre después, cuando el navegador está ocioso.
- Nunca lanza, nunca muestra nada, no escribe en la consola (salvo `debug: true`).
- Si finance no contesta, el sistema del cliente anda igual: la cola espera, con tope.
- Sin clave no hace nada. Así corre en desarrollo local, en tests y en SSR.

## Instalar

```bash
npm install @eiaifactory/monitor
```

La clave de cada ambiente se crea en finance → **Monitor → Proyectos y claves**, y se ve una sola
vez. Es un secreto: va en variables de entorno, nunca en el repo.

| Dónde | Variable |
|---|---|
| Front (Vite) | `VITE_MONITOR_CLAVE` |
| Edge functions | secreto `MONITOR_CLAVE` |
| Crons de la base | `monitor_clave` en el vault |

## Navegador

```ts
// src/main.tsx
import { initMonitor, onErrorQuery, onErrorMutation, setUsuario } from '@eiaifactory/monitor';
import { QueryCache, MutationCache, QueryClient } from '@tanstack/react-query';

initMonitor({
  clave: import.meta.env.VITE_MONITOR_CLAVE,
  release: import.meta.env.VITE_RELEASE,
  // Opcional: lo que no es un incidente para este sistema.
  ignorar: ['Failed to fetch dynamically imported module'],
});

// Aditivos: los onError de cada query o mutation siguen andando igual.
export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onErrorQuery }),
  mutationCache: new MutationCache({ onError: onErrorMutation }),
});

// Cuando hay sesión. Un id opaco (uuid), nunca un email.
setUsuario({ id: session.user.id, rol: perfil.rol });
```

`release` es el sha corto del build. En Railway, `RAILWAY_GIT_COMMIT_SHA` existe durante el build,
pero Vite sólo expone las variables con prefijo `VITE_`:

```ts
// vite.config.ts
define: {
  'import.meta.env.VITE_RELEASE': JSON.stringify(process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? 'local'),
},
```

Instalado, captura solo los errores no manejados (`error`) y las promesas rechazadas sin atajar
(`unhandledrejection`), sin `preventDefault` y sin pisar los handlers de la página.

| Función | Qué hace |
|---|---|
| `initMonitor({ clave, url?, release?, ignorar?, maxBuffer?, maxPorMinuto?, debug? })` | Instala los listeners. Una sola vez por página; las siguientes se ignoran. |
| `capturar(error, { ruta?, ubicacion?, contexto? })` | Reporta un error atajado a mano (el `catch` de un flujo que igual querés ver). |
| `setContext({ clave: valor })` | Suma datos a los próximos eventos. Sólo escalares; `undefined` saca la clave. Finance guarda sólo las claves de su lista cerrada (`http`, `paso`, `accion`, `prueba`, `tercero`): otra clave viaja y se descarta al llegar. |
| `setUsuario({ id, rol? })` / `limpiarUsuario()` | Quién estaba usando el sistema. |
| `onErrorQuery` / `onErrorMutation` | Para `QueryCache` / `MutationCache`. De la key se manda sólo el primer elemento si es texto (el nombre de la consulta), como `ubicacion`: el resto puede traer ids o filtros. |
| `esEsperado(error)` | La misma regla que usa el SDK para no reportar (ver abajo). |
| `flush()` | Procesa y manda lo pendiente ya. Nunca rechaza. |

## Edge functions (Supabase)

```ts
import { initMonitor, marcarFalla, withHandler } from 'npm:@eiaifactory/monitor@0.1.5/deno';

const monitor = initMonitor({
  clave: Deno.env.get('MONITOR_CLAVE'),
  funcion: 'cobrar',
  release: Deno.env.get('RELEASE'), // si el deploy lo define
});

Deno.serve(
  withHandler(
    monitor,
    async (req) => {
      // …la función de siempre
      return new Response(JSON.stringify(resultado), { headers: corsHeaders });
    },
    // Si la función lanza, esto es lo que se devuelve. Con los CORS de la función: sin ellos,
    // el navegador ve un error de CORS en vez del 500.
    { aRespuesta: () => new Response('{"error":"interno"}', { status: 500, headers: corsHeaders }) },
  ),
);
```

`withHandler` devuelve la respuesta de la función tal cual y manda **después**, en
`EdgeRuntime.waitUntil`: el usuario no espera al Monitor. Reporta lo que la función lanza y las
respuestas 5xx (como `cobrar: respondió 503`, **sin el cuerpo**: puede traer datos). Las 4xx son
la función contestando que no, y no se reportan. Lo que se capture a mano con
`monitor.capturar(error)` durante el request también sale al final.

**Qué paso falló (0.1.3).** Una 5xx que la función arma a mano puede decir en qué paso falló y con
qué código, sin que el body ni un header lo lleven. El body trae el mensaje crudo de Postgres, y un
header llegaría al navegador. Va fuera de banda:

```ts
if (rpc.error) {
  return marcarFalla(
    new Response(JSON.stringify({ error: 'db_error' }), { status: 500, headers: corsHeaders }),
    { paso: 'stock_loss_apply', codigo: rpc.error.code },
  );
}
```

`marcarFalla` devuelve la misma respuesta sin tocarla. `withHandler` reporta
`cobrar: respondió 500 en stock_loss_apply (57014)` con `codigo: '57014'`.
- El paso es un identificador fijo del código: la RPC, la tabla o el servicio de afuera
  (`[A-Za-z_][\w.]*`, lo que finance lee del mensaje).
- El código es un SQLSTATE o un `PGRSTnnn` que devolvió la base, o (desde la 0.1.4) un texto fijo
  del programa en minúscula: `[a-z][a-z0-9_]{0,63}`, como `timeout` o `anthropic_status_529`. Va
  escrito en el código o sale de una lista cerrada, **nunca** de algo que escribió una persona:
  la forma no deja pasar un email ni una frase, pero sí un `juan_perez`.

  ```ts
  return marcarFalla(respuesta502, { paso: 'anthropic', codigo: 'timeout' });
  // → «cobrar: respondió 502 en anthropic (timeout)», con codigo: 'timeout'
  ```
- Lo que no tenga esa forma se descarta y queda el mensaje de siempre, así nunca viaja un valor.
- Sin código, `codigo` es el status. Un `PT4xx` queda sólo en el mensaje: el usuario vio un 5xx, y
  como `codigo` lo descartaría como rechazo de negocio.

**La falla de un tercero (0.1.5).** Cuando lo que falló es un servicio de afuera (Interbanking, la
API de 47 Flete) y la causa no es nuestra, finance la manda a una sección propia del Monitor,
**Terceros**: no suma en los contadores, no avisa, no sube de prioridad y el robot no la toca. El SDK
sólo **propone**; finance decide:

- Es de un tercero sólo si el servicio está en la lista de finance (`interbanking`, `flete47`,
  `transbank`, `anthropic`, `resend`) **y** el código está en su vocabulario: `http_500`…`http_599`,
  `http_429` (nos pide que esperemos), `timeout`, `red` o `servidor` (el error del servidor viene
  adentro de su respuesta, como el `E-000` de 47 Flete). Todo lo demás entra como error, como siempre.
- Un `http_401` o `http_403` del servicio es **nuestro** (una credencial vencida, un permiso que
  falta): entra como error, en un solo problema por integración.
- Un evento con `huella_manual` (un cron, el CI) **nunca** es de Terceros.
- El código tiene que ser **lo que devolvió el servicio**, no el status de nuestra función: con
  `tercero` y sin código, `codigo` es nuestro 502 y finance lo deja como error.

En una 5xx, `marcarFalla` suma `tercero` (el servicio, que viaja como `contexto.tercero`) y `final`:

```ts
return marcarFalla(respuesta502, {
  paso: 'interbanking',
  codigo: 'http_503',        // lo que devolvió Interbanking
  tercero: 'interbanking',
  final: cuerpo.ultimo_intento !== false, // lo sabe quien reintenta
});
// → «interbanking-sync: respondió 502 en interbanking (http_503)», codigo 'http_503',
//   contexto { tercero: 'interbanking' }
```

- **`final: false`**: `withHandler` devuelve la respuesta igual y **no la reporta**, porque va a haber
  otro intento. Se reporta sólo el último. Por defecto, y con cualquier cosa que no sea `false`,
  `final` es `true`: si no se dice qué intento es, se reporta, nunca se pierde. Vale para cualquier
  5xx marcada: marcá `final: false` sólo en las fallas que de verdad se van a reintentar.
- `tercero` lleva la forma del paso (`[A-Za-z_][\w.]*`); si no la tiene, no viaja y el evento sale
  igual, como error.

Lo que **no** es una 5xx `withHandler` no lo ve (el 429 que frena el día y se contesta 200, un
401/403 del servicio): va por `reportarTercero`, que lo captura a mano **sin `status`**, así
`esEsperado` no descarta el 401/403. Sale con lo demás al terminar el request de `withHandler`;
fuera de él, con `monitor.flush()`.

```ts
import { reportarTercero } from 'npm:@eiaifactory/monitor@0.1.5/deno';

reportarTercero(monitor, { servicio: 'interbanking', codigo: 'http_429', paso: 'saldos', final: true });
// → «interbanking-sync: interbanking falló en saldos (http_429)», tipo TerceroError
```

Usá uno u otro para la misma falla, no los dos: serían dos eventos.

| Opción de `withHandler` | |
|---|---|
| `esEsperado(error)` | Además de los esperados de siempre. |
| `aRespuesta(error)` | La respuesta cuando la función lanza. Default: `500 {"error":"error_interno"}`. |

**Node (Railway u otro servidor):** la misma entrada (`import … from '@eiaifactory/monitor/deno'`),
con `origen: 'servidor'`. Sin `EdgeRuntime`, el envío sale sin esperarlo.

## Qué no se reporta

Decisión del spec: los rechazos de negocio y los `toast.error` no son incidentes.

- **`PT4xx`**: el `RAISE` de negocio de las funciones de la base (`raise exception using errcode = 'PT402'`).
- **`AbortError`**: una petición cancelada a propósito.
- **401 / 403**: sesión vencida o sin permiso. También los `Auth*` de Supabase con status 4xx
  (contraseña mal escrita, mail sin confirmar). El 401/403 de un servicio de afuera sí se reporta,
  con `reportarTercero` (0.1.5).
- **Lo que tira una extensión del navegador** (0.1.6): todas las URLs del stack son de extensión
  (`chrome-extension://`, `moz-extension://`, `safari-web-extension://`…). Si el stack trae una sola
  URL del sistema, o ninguna, se reporta.
- Lo que el cliente declare en `ignorar` (texto contenido en el mensaje, o una regex).

## Frenos del lado del cliente

| | Navegador | Servidor |
|---|---|---|
| Colapso | El mismo error, en el mismo lugar (`ubicacion`) y con el mismo `codigo`, en 10 s viaja una vez, con `repeticiones` | — |
| Tope | 20 eventos nuevos por minuto (`maxPorMinuto`) | — |
| Ráfaga | Hasta 100 errores esperando a ser procesados; lo que llega con eso lleno se pierde | — |
| Cola | 50 (`maxBuffer`) en `localStorage`, hasta 128 KB; descarta lo más viejo | 50 en memoria |
| Envío | Cada 2 s o al juntar 10; lotes de hasta 20 eventos y 60 KB | Al terminar el request |
| Timeout | 3 s | 2 s |
| Red caída o 5xx | Espera 1 → 2 → 4 → 30 s | Un reintento |
| `429` | Espera `Retry-After`; si el navegador no lo puede leer, hasta el próximo minuto | Espera `Retry-After` (hasta 10 s) y reintenta una vez |
| `413` | Parte el lote a la mitad | Parte el lote a la mitad |
| `401` | Se apaga hasta la próxima carga | Se apaga |

Un reintento manda los mismos `id_externo`: finance lo cuenta como duplicado, no suma dos veces.
Al irse de la página (`pagehide`, o la pestaña pasa a segundo plano), lo pendiente se guarda y
sale en un `fetch` con `keepalive`; si el navegador no lo deja salir, va en la próxima carga.

PII, primera línea (la segunda es finance): los valores de `contexto` cuyas claves parecen
sensibles (`mail`, `tel`, `phone`, `dni`, `cuit`, `pass`, `token`, `secret`, `key`, `clave`) se
reemplazan por `[redactado]`; emails y teléfonos se redactan en el mensaje, el stack, la ruta y
el contexto; la ruta viaja sin query ni hash; un `usuario_id` con `@` se redacta.

La segunda línea, en finance, es más estricta que esta (desde el 20-oct-2026), y es la que decide
qué se guarda:
- del `contexto` guarda sólo su lista cerrada de claves;
- en la ruta y el stack cambia por `:id` los uuid y los segmentos de 4+ dígitos (`/clientes/12345`);
- una `ocurrido_at` fuera de `[llegada − 7 días, llegada + 5 min]` se reemplaza por la hora de llegada.

El SDK no lo hace todavía: en octubre no entraba en el presupuesto del navegador (ver
`docs/historia/PLAN-SDK.md`).

## El contrato HTTP v1

Congelado: cambiarlo es versionar (`/v2`), no editar.

**Endpoint.** `POST https://qoyskdjcjyjxcnhruhni.supabase.co/functions/v1/monitor-ingesta`.
CORS abierto (`*`), `OPTIONS` → 204.

**Auth.** `Authorization: Bearer eiai_mon_<ambiente>_<32 hex>`. La clave es la única autoridad
sobre proyecto y ambiente: el cuerpo no los declara, y si los declara se ignoran. Nunca en la URL.

**Cuerpo.** Siempre un lote: `{ "eventos": [ … ] }`, **hasta 20 eventos** (los que sobran se
rechazan uno por uno con `lote_excedido`) y **hasta 64 KB** (si no, `413` y se rechaza entero).

| Campo | Tipo | Req | Tope | Qué es |
|---|---|---|---|---|
| `id_externo` | uuid | sí | — | Idempotencia: repetido cuenta como `duplicados`, no suma |
| `origen` | `browser` · `edge` · `servidor` · `db` · `ci` · `deploy` | sí | — | `latido` es reservado de finance |
| `mensaje` | string | sí | 1024 | Se recorta, no se rechaza |
| `ocurrido_at` | ISO-8601 | no | — | Default: cuándo llegó. Fuera de `[llegada − 7 d, llegada + 5 min]`, también cuándo llegó, y la recibida queda en `contexto._ocurrido_fuera_de_rango` |
| `tipo_error` | string | no | 128 | `TypeError`, `PostgrestError`, `XX000`… |
| `codigo` | string | no | 64 | SQLSTATE, status HTTP, code de PostgREST, o un texto fijo del programa (`timeout`) |
| `stack` | string | no | 8192 | Crudo |
| `ubicacion` | string | no | 256 | Función edge, nombre del cron, consulta |
| `ruta` | string | no | 512 | `pathname`, sin query. Uuids y segmentos de 4+ dígitos se guardan como `:id` |
| `release` | string | no | 64 | Sha corto del build |
| `usuario_id` | string | no | 64 | Id opaco; con `@` se redacta |
| `rol` | string | no | 64 | |
| `dispositivo_id` | string | no | 64 | Uuid del dispositivo |
| `user_agent` | string | no | 512 | |
| `contexto` | objeto plano de escalares | no | 2 KB | Se guardan sólo `http` (entero 0-599), `paso`, `accion` (una etiqueta sin dígitos, `@` ni `:`), `prueba`, `tercero` (el servicio de afuera que falló, ver «La falla de un tercero») y `_cortado`. Lo demás se descarta y se cuenta en `_descartadas` |
| `repeticiones` | entero ≥ 1 | no | — | Colapso local. Default 1 |
| `huella_manual` | string | no | 128 | Reemplaza la agrupación calculada (`cron:<función>`, como hace `app.run_job`) |

Los topes son en caracteres. Un texto más largo se recorta con la marca `…[cortado]`.

**Respuestas.**

| Status | Cuerpo | Cuándo |
|---|---|---|
| `202` | `{ "recibidos": n, "duplicados": n, "rechazados": [{ "i": 0, "motivo": "…" }] }` | La clave vale. Motivos por evento: `sin_id_externo` · `id_externo_invalido` · `origen_invalido` · `sin_mensaje` · `lote_excedido` · `evento_invalido` |
| `400` | `{ "error": "cuerpo_invalido" }` | No es JSON o no tiene `eventos[]` |
| `401` | `{ "error": "clave_invalida" }` | Sin header, clave desconocida o revocada |
| `413` | `{ "error": "cuerpo_excedido" }` | Más de 64 KB |
| `429` | `{ "error": "cuota_excedida" }` + `Retry-After` | Cuota por clave y minuto de reloj agotada |
| `405` | — | Método que no es `POST` ni `OPTIONS` |

Cómo se agrupa (lo hace finance, no el emisor): mismo origen, tipo, mensaje (sin ids, hashes ni
números) y primer frame del stack son el mismo problema. Del frame se sacan el hash del chunk de
Vite (también los que traen `-` o `_`), la línea y la columna, y en un chunk hasheado también el
nombre de función, que el minificador cambia en cada build: el mismo error no se parte en un
problema por deploy. Sin stack, cuentan sólo origen, tipo y mensaje. `huella_manual` reemplaza ese
cálculo.

### Con `curl`

```bash
curl -X POST "https://qoyskdjcjyjxcnhruhni.supabase.co/functions/v1/monitor-ingesta" \
  -H "Authorization: Bearer $MONITOR_CLAVE" \
  -H "Content-Type: application/json" \
  -d "{\"eventos\":[{\"id_externo\":\"$(uuidgen)\",\"origen\":\"ci\",\"mensaje\":\"falló el build\",\"ubicacion\":\"deploy.yml\"}]}"
```

### Desde un cron de la base (`net.http_post`)

El patrón es envolver cada job en una función que ataja el error y avisa, con la clave en el vault
del cliente. Es la migración que corre en producción en Mercado Fratelli
(`20260929130000_monitor_run_job.sql`). Sólo cambian el ejemplo del cron, la referencia al plan de
Fratelli en el `comment` y un comentario sobre `PT4xx`. Tres decisiones que no son obvias:

- **No re-lanza la excepción.** `net.http_post` encola el pedido en una tabla y un worker lo manda
  después: si el job re-lanzara, la transacción se revertiría y el aviso con ella. Deja el error en
  los logs de Postgres con `raise warning`. Consecuencia: en `cron.job_run_details` el job figura
  `succeeded` aunque haya fallado. La falla se ve en el Monitor.
- **Sin `monitor_clave` en el vault no manda nada.** La clave se carga a mano por ambiente, nunca en
  la migración, que es la misma en dev y en prod. Así la migración se puede aplicar antes de que
  exista la clave.
- **Sólo pg_cron la llama**: `revoke` para `public`, `anon` y `authenticated`. Es `security definer`.

```sql
create extension if not exists pg_net with schema extensions;

create or replace function app.run_job(p_fn text)
returns void
language plpgsql
security definer
-- Vacío: todo va calificado. Las funciones de los crons fijan su propio `search_path`.
set search_path = ''
as $$
declare
  v_estado text;
  v_mensaje text;
  v_clave text;
begin
  -- El cast a `regproc` valida que la función exista y la escribe bien citada. Adentro del
  -- bloque a propósito: un nombre mal escrito en el cron también es un cron que falla.
  execute format('select %s()', p_fn::regproc);
exception when others then
  get stacked diagnostics v_estado = returned_sqlstate, v_mensaje = message_text;

  -- PT4xx es un rechazo de negocio, no un incidente.
  if v_estado not like 'PT4%' then
    select decrypted_secret into v_clave
    from vault.decrypted_secrets
    where name = 'monitor_clave';

    if v_clave is not null then
      perform net.http_post(
        url := 'https://qoyskdjcjyjxcnhruhni.supabase.co/functions/v1/monitor-ingesta',
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || v_clave,
          'Content-Type', 'application/json'
        ),
        body := jsonb_build_object('eventos', jsonb_build_array(jsonb_build_object(
          'id_externo', gen_random_uuid(),
          'origen', 'db',
          'mensaje', v_mensaje,
          'codigo', v_estado,
          'ubicacion', 'cron ' || p_fn,
          -- Un problema por cron, sea cual sea el mensaje de cada falla.
          'huella_manual', 'cron:' || p_fn
        )))
      );
    end if;
  end if;

  raise warning 'app.run_job(%): % (SQLSTATE %)', p_fn, v_mensaje, v_estado;
end;
$$;

comment on function app.run_job(text) is
  'Corre la función de un cron y, si falla con algo que no es PT4xx, avisa al Monitor de finance (net.http_post con monitor_clave del vault). No re-lanza: el aviso se revertiría con la transacción.';

-- Sólo pg_cron (corre como postgres) la llama: ni un usuario ni la API.
revoke all on function app.run_job(text) from public, anon, authenticated;

-- Cada cron pasa por el wrapper. `cron.schedule` con un nombre que ya existe actualiza ese job.
select cron.schedule('<nombre-del-job>', '0 3 * * *', $$select app.run_job('app.<funcion_del_cron>');$$);
```

El esquema `app` tiene que existir y no estar expuesto por la API. La clave va al vault de cada
ambiente: `select vault.create_secret('<clave>', 'monitor_clave');`.

## Uso (0.2.0)

Qué pantallas se abren y qué filtros se ven y se tocan, para que finance diga quién usa el sistema y
qué no toca nadie. Es **otra entrada** (`@eiaifactory/monitor/uso`), con su propio endpoint
(`monitor-uso`) y su propio presupuesto de tamaño (2112 B gzip). La de errores no cambia: un sistema
puede tener una, la otra o las dos. Usa la misma clave del Monitor del navegador. La lista de personas
no: esa pide la **clave de servidor** del ambiente, que vive sólo en el vault de la base del cliente
(abajo).

La regla es la misma: **invisible para el usuario final**. Cada función retorna enseguida, no lanza,
no escribe en la consola (salvo `debug: true`) y no toca la red ni el `localStorage` en el mismo
tick. Si finance no contesta, el sistema anda igual: el uso se puede perder, la pantalla nunca.

```ts
// src/main.tsx
import { initUso } from '@eiaifactory/monitor/uso';

initUso({
  clave: import.meta.env.VITE_MONITOR_CLAVE,
  release: import.meta.env.VITE_RELEASE,
  // El mapa del sistema (secciones, pantallas, acciones). Se carga sólo si finance lo pide.
  mapa: () => import('./lib/uso/mapa.json').then((m) => m.default),
});
```

```ts
// Donde se resuelve la sesión, junto al setUsuario de errores. Un id opaco, nunca un email.
import { limpiarUsuarioUso, setUsuarioUso } from '@eiaifactory/monitor/uso';

setUsuarioUso({ id: session.user.id, rol: perfil.rol });
// Al cerrar sesión:
limpiarUsuarioUso();
```

**Las pantallas, con React Router.** La pantalla es el **patrón** de la ruta (`/clientes/:id`), no la
URL: ni ids ni query. Un componente montado una vez dentro del router:

```tsx
import { useEffect } from 'react';
import { matchRoutes, useLocation } from 'react-router-dom';
import { visita } from '@eiaifactory/monitor/uso';
import { rutas } from './rutas';

export function MedirUso() {
  const { pathname, search } = useLocation();
  const patron =
    (matchRoutes(rutas, pathname) ?? [])
      .map((m) => m.route.path ?? '')
      .join('/')
      .replace(/\/+/g, '/') || '/';
  const pestana = new URLSearchParams(search).get('tab') ?? undefined;
  // Depende del patrón, no de la URL: pasar de /clientes/1 a /clientes/2 no es otra visita.
  useEffect(() => visita(patron, pestana), [patron, pestana]);
  return null;
}
```

**Los filtros del kit.** `muestra` al montar (el filtro se dibujó) y `filtro` al cambiar (se tocó),
con la etiqueta, **nunca el valor**:

```tsx
import { filtro, muestra } from '@eiaifactory/monitor/uso';

export function FilterSelect({ label, onChange, ...props }: FilterSelectProps) {
  useEffect(() => muestra(label), [label]);
  return (
    <Select
      {...props}
      onValueChange={(v) => {
        filtro(label); // «Estado», no «Estado: pagado»
        onChange(v);
      }}
    />
  );
}
```

Una acción con nombre, donde pasa: `accion('Exportar')`.

| Función | Qué hace |
|---|---|
| `initUso({ clave, url?, release?, mapa?, debug? })` | Una vez por página; las siguientes se ignoran. Sin clave, o fuera del navegador (SSR, Deno, tests), no hace nada nunca más. |
| `setUsuarioUso({ id, rol? })` / `limpiarUsuarioUso()` | Quién usa el sistema. **Sin usuario no se anota nada.** |
| `visita(pantalla, pestana?)` | Se abrió una pantalla (o una pestaña de ella). |
| `muestra(nombre)` | Se dibujó un filtro. Viaja una vez por sesión, pantalla y nombre. |
| `filtro(nombre)` | Se tocó un filtro. |
| `accion(nombre)` | Pasó una acción con nombre. |
| `flushUso()` | Manda lo pendiente ya. Nunca rechaza. |

`muestra`, `filtro` y `accion` van con la pantalla (y la pestaña) de la última `visita`.

### Cómo cuenta

- **Sesión.** Vive en `localStorage` (`eiai_uso_sesion`: `{ id, t, u }`, con la última actividad y
  el usuario). Empieza una nueva si no hay, si pasaron más de 30 min sin actividad o si cambió la
  persona (la caja que deja una cajera y toma otra). Empezar una sesión manda una `entrada`, con la
  pantalla en la que está. Las pestañas del mismo navegador comparten la sesión; recargar no es
  entrar de nuevo. Si el storage está bloqueado, la sesión sigue en memoria por esa carga.
- **Dispositivo.** `eiai_monitor_dispositivo`, la misma llave que la entrada de errores.
- **Antirruido.** Una `visita` igual a la anterior (misma pantalla y pestaña) dentro de 2 s no viaja:
  es el doble efecto de React StrictMode. Una `muestra` viaja una vez por sesión, pantalla y nombre.
- **La visita que llega antes que el usuario.** Si la ruta se dibuja antes de que resuelva la sesión
  (los efectos de los hijos corren antes que los del provider), esa pantalla se anota cuando llega
  `setUsuarioUso`. Lo mismo si cambia la persona en la misma pantalla.
- **Envío.** En memoria, hasta 200 (lo que sobra, lo más viejo, se pierde). Sale a los 30 s de lo
  primero que se anotó, o al juntar 20, en lotes de hasta 50; al irse de la página (`pagehide`, o la
  pestaña pasa a segundo plano), sale ya, con `keepalive`. Timeout de 3 s.

### Privacidad

- **Nunca un email.** Un `@` en cualquier texto del evento (usuario, rol, pantalla, pestaña, nombre,
  release) y ese evento no sale del dispositivo. Un `usuario_id` con `@` no manda nada.
- **Nunca lo tipeado.** Un buscador manda `filtro('Buscar')`, sin el texto.
- **Nunca el valor de un filtro.** La etiqueta (`Estado`), no lo elegido (`pagado`).
- **Nunca la URL.** La pantalla es el patrón; igual, finance cambia por `:id` los uuid y los
  segmentos de 4+ dígitos.
- **El nombre de la persona no sale del navegador.** Lo manda la base del cliente (`personas`, abajo).

### El contrato de `monitor-uso` v1

**Endpoint.** `POST https://qoyskdjcjyjxcnhruhni.supabase.co/functions/v1/monitor-uso` (`url` lo
cambia). `Authorization: Bearer <clave>` y `Content-Type: application/json`, como la ingesta de
errores. El cuerpo trae **una sola** de estas llaves:

- `{ "eventos": [ … ] }`: **hasta 50 eventos** y 60 KB por POST.
- `{ "mapa": { … }, "release": "…" }`: el mapa que devuelve `mapa()`, tal cual. Sale una vez por
  carga de la página y sólo si finance lo pidió. Con la clave del navegador, finance **sólo suma** lo
  que no estaba: una etiqueta, una sección o las tareas atadas de algo que ya existe se cambian con
  la clave de servidor.
- `{ "personas": [ … ] }`: la lista de personas (nombre y rol, sin mail). No la manda el SDK, sino
  un cron de la base del cliente con la **clave de servidor** (`monitor_uso_clave` en el vault, se
  genera en finance → Monitor → Proyectos y claves). Con la clave del navegador, `403`: esa clave
  está en el bundle y cualquiera que abra el sistema la ve.

| Campo del evento | Tipo | Tope | Qué es |
|---|---|---|---|
| `id_externo` | uuid | — | Idempotencia: un reintento no cuenta dos veces |
| `tipo` | `entrada` · `visita` · `muestra` · `filtro` · `accion` | — | |
| `ocurrido_at` | ISO-8601 | — | Finance la acota a `[llegada − 7 d, llegada + 5 min]` |
| `pantalla` | string | 200 | El patrón de la ruta |
| `pestana` | string | 60 | |
| `nombre` | string | 80 | La etiqueta del filtro o de la acción |
| `usuario_id` | string | 64 | Requerido. Id opaco, nunca un email |
| `rol` | string | 64 | |
| `sesion_id` | string | 64 | |
| `dispositivo_id` | string | 64 | |
| `release` | string | 64 | El sha corto del build. El SDK no lo corta: tiene que entrar |
| `fuente` | — | — | Finance la ignora: la pone según la clave (`navegador`, o `base` con la de servidor) |

El SDK corta cada texto a su tope antes de mandarlo, salvo `release`.

| Status | Cuerpo | Qué hace el SDK |
|---|---|---|
| `202` | `{ "recibidos", "duplicados", "rechazados": [{ "i", "motivo" }], "activa", "mapa" }` | Listo. Los `rechazados` no se reintentan |
| `202` con `activa: false` | | El uso está apagado para ese ambiente: deja de mandar y tira lo pendiente, hasta la próxima carga |
| `202` con `mapa: 'falta'` | | Si hay `mapa`, lo carga (una vez) y manda `{ mapa, release }` (una vez). Si el cargador falla, sigue sin mapa |
| `401` | `{ "error": "clave_invalida" }` | Se apaga hasta la próxima carga |
| `404` | | Ese finance todavía no tiene `monitor-uso`: se apaga hasta la próxima carga, sin reintentar (0.2.1) |
| `403` | `{ "error": "personas_pide_clave_de_servidor" }` | No le pasa al SDK: sólo responde a `personas` con la clave del navegador |
| `429` | `{ "error": "cuota_excedida" }` + `Retry-After` | Espera `Retry-After` (hasta 60 s; si el navegador no lo puede leer, hasta el próximo minuto) y reintenta una vez |
| `413` | | Parte el lote a la mitad, una vez |
| `5xx`, red caída o 3 s sin respuesta | | Reintenta una vez a los 2 s. Si la segunda vez tampoco hay respuesta (red, CORS o el plazo; no un 5xx), se apaga hasta la próxima carga: no junta nada sin conexión (0.2.1) |
| `400` y otros `4xx` | | Descarta el lote |

Cada lote tiene **una sola segunda oportunidad**: el reintento o las dos mitades. Si vuelve a
fallar, se pierde. A diferencia de los errores, el uso no se guarda en el storage para mandarlo en
la próxima carga.

## Qué NO hace

- **Sin sourcemaps**: el stack llega minificado; se agrupa igual por frame normalizado.
- **Sin breadcrumbs, performance ni session replay.** La entrada de errores manda errores; la de uso,
  sólo lo que el sistema le pide (pantallas, filtros y acciones con nombre): no mira clics ni teclas
  por su cuenta.
- **No reintenta los eventos que finance rechaza** en un `202` (`rechazados`): un evento inválido
  no se arregla reenviándolo.
- **Varias pestañas comparten la cola guardada**: la última que guarda gana. Se puede perder algo
  pendiente de una pestaña que se cierra dentro de los 2 s de otra; el resto ya salió.
- **El envío al irse es un intento**: si el navegador no deja salir el `keepalive`, los errores salen
  en la próxima carga del mismo dispositivo; el uso pendiente se pierde.

## Desarrollo

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run tamano
```

`tamano` falla si una entrada del navegador pasa de su presupuesto: la de errores (`dist/browser.js`)
de **4,25 KB gzip** (4352 B: presupuesto del spec, D7) y la de uso (`dist/uso.js`) de **2112 B gzip**
(2048 B en la 0.2.0; la 0.2.1 sumó callarse ante un 404 o sin respuesta).
Publicar es crear un tag `vX.Y.Z` igual a la versión de `package.json`: el workflow `publish.yml`
publica en npm con provenance.

## Licencia

[MIT](LICENSE)
