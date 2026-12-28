# Plan — SDK `@eiaifactory/monitor` v0.1.0

**Progreso General:** `100%`

**Spec:** [`SPEC-MONITOR.md`](https://github.com/eiaifactory/eiaifactory-finance/blob/main/docs/historia/SPEC-MONITOR.md)
(repo `eiaifactory-finance`, §«El contrato HTTP v1» y §«SDK») · **Plan de finance:**
[`PLAN-MONITOR.md`](https://github.com/eiaifactory/eiaifactory-finance/blob/main/docs/historia/PLAN-MONITOR.md)
(este SDK va entre su PR A, ya mergeado, y el piloto de Fratelli) · **Revisado con `/plan-review` el
2026-09-27** · **Estado:** v0.1.0 publicada en npm el 2026-09-28 y andando en Supabase Edge desde el
2026-09-29 (piloto de Fratelli en staging). De la v0.1.1 a la **v0.1.5** las publicó `publish.yml`
con provenance, entre el 2026-10-10 y el 2026-11-22; `latest` en npm es la 0.1.5

## TLDR

Una librería TypeScript sin dependencias que manda los errores de un sistema de cliente al
Monitor de finance, contra el contrato HTTP v1 que ya está en producción (`monitor-ingesta`).
Dos entradas: **navegador** (captura sola los errores no manejados y los de React Query) y
**servidor** (`./deno`: envuelve una edge function de Supabase; anda en cualquier runtime con
`fetch`). La regla que manda sobre todo lo demás es la **Regla 0 del spec: invisible para el usuario
final** — capturar no hace red ni escribe storage en el mismo tick, nunca lanza, nunca muestra
nada, y si finance no contesta el sistema del cliente anda igual. Se publica en npm como
`@eiaifactory/monitor` para que el piloto de Fratelli lo instale.

## Decisiones Críticas

**Ya tomadas en el spec** (no se reabren acá): paquete npm público `@eiaifactory/monitor`, semver;
`exports` con `"."` (navegador) y `"./deno"` (la resolución de subpaths `npm:` en Supabase Edge está
verificada: finance ya despliega `npm:react@18.3.1/jsx-runtime`); clave en `Authorization: Bearer`,
nunca en la URL; sin `sendBeacon`; la huella la calcula el server; el SDK redacta PII como
**primera línea** (la segunda es finance); sin dependencias; ≤ 4 KB gzip la entrada del navegador
(4,25 KB desde la 0.1.6: D7, ver esa sección).

**Decididas por Mariano (27-sep):**

1. **El repo pasa a público**, para publicar con provenance (npm no la genera desde repos
   privados desde julio de 2023). El cambio lo hace Mariano en GitHub.
2. **Licencia MIT.**
3. **`url` es opcional** y apunta por defecto a
   `https://qoyskdjcjyjxcnhruhni.supabase.co/functions/v1/monitor-ingesta`: cada cliente configura
   sólo la clave. Si finance cambia de URL, sale una versión nueva del SDK.

**Del plan:**

- **El contrato se copia, no se importa.** `src/core/contrato.ts` es una copia de
  `supabase/functions/_shared/monitor/tipos.ts` de finance (orígenes, topes, tamaño de lote y de
  cuerpo), con el link a la fuente en la cabecera. El server es la autoridad: si el SDK manda algo
  de más, finance lo recorta o lo rechaza por evento, nunca el lote entero.
- **Capturar sólo encola en memoria.** `capturar()` guarda el error crudo y retorna. Normalizar,
  limpiar, colapsar, persistir y mandar corre después, en `requestIdleCallback` (con
  `setTimeout(0)` donde no existe, Safari). Es lo que hace que no se note.
- **Los lotes se arman por cantidad Y por tamaño.** Hasta 20 eventos y hasta 60 KB serializados.
  *(Revisión: con los topes del contrato un evento puede pesar ~12 KB —mensaje 1 KB, stack 8 KB,
  contexto 2 KB—, así que 20 juntos pasan de los 64 KB de la ingesta, que contesta 413 por el lote
  entero. El plan original descartaba ese lote: se perdían 20 errores reales.)* Si igual llega un
  413, el lote se parte a la mitad y se reintenta; sólo un evento que por sí solo no entra se
  descarta, y con los topes del contrato eso no puede pasar.
- **`Retry-After` no se puede leer desde el navegador.** La ingesta no manda
  `Access-Control-Expose-Headers`, y `Retry-After` no es un header que CORS deje ver por defecto
  (verificado en `monitor-ingesta/index.ts:40-47`). El SDK usa el header si lo ve (servidor) y, si
  no, espera al próximo minuto de reloj, que es como se cuenta la cuota. Finance suma el
  `Expose-Headers` en su PR B (se anota en su plan en el paso 8).
- **Los lotes normales van con `fetch` común, sin `keepalive`.** El `Authorization` fuerza un
  preflight de CORS, y Chrome rechazó históricamente `keepalive` con preflight. Sólo el envío al
  irse de la página usa `keepalive`; si el navegador no lo deja, lo pendiente ya está en
  `localStorage` y sale en la próxima carga (el respaldo que el spec acepta). El paso 7 prueba en
  Chrome real cuál de los dos pasa.
- **Irse de la página es `pagehide` y también `visibilitychange` a oculto.** *(Revisión: en el
  celular el sistema mata pestañas en segundo plano sin disparar `pagehide`; ocultarse es el último
  momento seguro.)*
- **El SDK no puede reportarse a sí mismo.** Toda promesa que crea tiene su `catch`, y un guard de
  reentrada ignora lo que se captura mientras el SDK procesa. *(Revisión: sin esto, un `fetch`
  fallido sin atajar dispara `unhandledrejection`, el SDK lo captura, vuelve a fallar al mandarlo…
  un bucle en el navegador del cliente.)*
- **Frenos del lado del cliente:** colapso de repetidos en una ventana de 10 s (`repeticiones`, sólo
  sobre lo que todavía está en la cola), tope de 20 eventos por minuto por dispositivo, cola de 50
  en `localStorage` que descarta lo más viejo, envío cada 2 s o al juntar 10, timeout de 3 s. Ante
  red caída o 5xx, espera 1 → 2 → 4 → 30 s. Ante 401 (clave inválida o revocada) **se apaga** hasta
  la próxima carga: insistir con una clave mala es martillar a finance para nada. Un reintento
  manda los mismos `id_externo`, así que finance lo cuenta como duplicado y no suma dos veces.
- **Servidor: responde primero, manda después.** `withHandler` devuelve la respuesta que
  devolvería la función y manda en `EdgeRuntime.waitUntil`, con un intento de 2 s y un reintento.
  Si no hay `EdgeRuntime` (Deno o Node fuera de Supabase), lo manda sin esperarlo. Reporta lo que
  lanza la función y **las respuestas 5xx**, con el mensaje `<función>: respondió <status>` y nunca
  el cuerpo (puede traer datos). `origen` es `edge` por defecto y `servidor` para Node/Railway: una
  opción de una línea que evita otra entrada cuando se sume la landing.
- **Qué es «esperado» y no se reporta:** errores de negocio de PostgREST (`PT4xx`, los `RAISE`
  del cliente), `AbortError`, 401/403 de auth, y lo que el cliente declare con `ignorar`
  (Fratelli: el chunk viejo después de un deploy). Es la decisión del spec: los `toast.error` y los
  rechazos de negocio no son incidentes. De React Query se toma sólo el primer elemento de la
  `queryKey`, si es un string (el nombre de la consulta), como `ubicacion`: el resto puede traer ids
  o filtros.
- **No-op sin clave y sin `window`** (desarrollo local, SSR, tests del cliente).
- **Sin `console` propio**, salvo `debug: true`, que loguea a `console.debug` para integrar.
- **Los nombres de las variables son los de la pantalla de finance** («Dónde va»):
  `VITE_MONITOR_CLAVE` en el front, secreto `MONITOR_CLAVE` en las edge, `monitor_clave` en el vault.
- **Herramientas:** `tsup` (esbuild) para el build, `vitest` + `happy-dom` para los tests, TypeScript
  estricto. En esta máquina los tests corren con el Node de 64 bits portable (el instalado es de
  32 bits y vitest 4 no arranca); en CI, Ubuntu con Node 22.
- **El primer commit va directo a `main`, con tu OK**: el repo está vacío y un PR necesita una rama
  base. Lleva sólo este plan, el README mínimo y la licencia. Todo lo demás va en `feat/sdk-v0` con
  su PR. La rama local se renombra de `master` a `main`, como en el resto de los repos.

## Tareas

- [x] 🟩 **Paso 0: Prerrequisitos** (Mariano, 2026-09-28)
  - [x] 🟩 OK para el primer push a `main` (plan, README mínimo, `LICENSE` MIT).
  - [x] 🟩 Repo `eiaifactory/monitor` público.
  - [x] 🟩 Cuenta de npm (con verificación en dos pasos: sin ella npm rechaza el publish con 403) y
    organización `eiaifactory`.
  - [x] 🟩 Primera publicación a mano desde `main` (sin provenance: la pone sólo el CI) y trusted
    publisher configurado en npmjs.com (organización `eiaifactory`, repo `monitor`, workflow
    `publish.yml`). La configuración se prueba de verdad con el primer tag que publique el CI.

- [x] 🟩 **Paso 1: Andamiaje** (en `feat/sdk-v0`)
  - [x] 🟩 `package.json`: `@eiaifactory/monitor` 0.1.0, `type: module`, `exports` `"."` →
    `dist/browser.js` y `"./deno"` → `dist/deno.js` (con `types`), `files: ["dist"]`,
    `sideEffects: false`, `publishConfig.access: public`, `repository` exacto, `license: MIT`.
  - [x] 🟩 `tsconfig.json` estricto; `tsup.config.ts` (dos entradas, ESM, `dts`, minificado, es2020,
    sin chunks compartidos); `vitest.config.ts` (proyecto `browser` con `happy-dom`, `node` para el
    resto); `.gitignore` y `.gitattributes` (LF).
  - [x] 🟩 `npm install` (con el npm del sistema corriendo sobre el Node x64 portable: el npm del
    portable quedó roto), typecheck, test y build en verde. Versiones: vitest 4.1 y TypeScript 5.9
    (vitest 5 pide Node 22 y TS 7 es el port nativo, sin garantía con el `dts` de tsup).

- [x] 🟩 **Paso 2: El núcleo** (`src/core/`, sin DOM ni Deno, con test cada uno)
  - [x] 🟩 `contrato.ts`: copia de tipos, topes y `recortar` de finance, con el link a la fuente.
  - [x] 🟩 `normalizar.ts`: `Error`, PostgREST (`code` → `codigo`; `details` y `hint` NO se mandan:
    traen valores de filas), Functions/Auth (`status`, `context.status`), strings, primitivos,
    circulares, Proxies que lanzan. Un objeto plano o array va como JSON; cualquier otro (un `Event`
    rechazado) como su etiqueta (`[object Event]`). `armarEvento` aplica topes y PII.
  - [x] 🟩 `pii.ts`: la regla de finance con sus mismos casos de test. El teléfono **sin
    lookbehind**: es error de sintaxis en Safari < 16.4 y rompería el bundle del cliente.
  - [x] 🟩 `colapso.ts`: FNV-1a de origen + tipo + mensaje + primer frame, ventana de 10 s.
  - [x] 🟩 `cola.ts`: tope con descarte de lo más viejo, tope por minuto de reloj, sin colapsar sobre
    lo que está en vuelo; persistencia con **tope de 128 KB** (el `localStorage` es del cliente).
  - [x] 🟩 `envio.ts`: lotes de hasta 20 y 60 KB; 202/400/401/413/429/5xx según el contrato. El
    timeout **corta por su cuenta además de abortar**: un `fetch` que ignora la señal (un
    polyfill) dejaba el envío colgado para siempre (lo encontró un test).
  - [x] 🟩 `esperado.ts` (PT4xx, `AbortError`, 401/403, y los `Auth*` de Supabase con 4xx:
    contraseña mal escrita) e `ignorar` con `search` (una regex con `/g` alternaba con `test`);
    `id.ts` con respaldo `getRandomValues` → `Math.random` (http en la red del local).

- [x] 🟩 **Paso 3: Entrada del navegador** (`src/browser/`)
  - [x] 🟩 `initMonitor` (una vez por página; sin clave o sin `window`, no-op), listeners con
    `addEventListener` (no pisa `window.onerror`).
  - [x] 🟩 `capturar`, `setContext` (suma; `undefined` saca), `setUsuario`, `limpiarUsuario`, `flush`,
    `esEsperado`, `onErrorQuery` / `onErrorMutation`.
  - [x] 🟩 Procesamiento diferido con guard de reentrada; `dispositivo_id` y la cola se leen al
    procesar, no al iniciar. Hasta 100 errores crudos esperando (freno de memoria en una ráfaga).
  - [x] 🟩 Envío cada 2 s o al juntar 10; tras un fallo manda la espera del backoff (un test
    encontró que la pisaban los 2 s); `pagehide` y `visibilitychange` con `keepalive`.
  - [x] 🟩 Todo envuelto: storage que tira, `fetch` inexistente, circulares, 1 MB.

- [x] 🟩 **Paso 4: Entrada de servidor** (`src/deno/`)
  - [x] 🟩 `initMonitor({ clave, url?, release?, funcion, origen? })` + `capturar` + `flush` (2 s por
    intento, un reintento a 1 s; ante 429 espera `Retry-After` hasta 10 s). Flushes concurrentes
    comparten el envío en curso.
  - [x] 🟩 `withHandler`: la misma respuesta; 5xx reportada sin cuerpo; si lanza, `aRespuesta` o 500
    JSON (y si `aRespuesta` lanza, el 500). **Al terminar manda todo lo capturado en el request**,
    también lo capturado a mano antes de un 200. Pasa los argumentos extra de `Deno.serve`.
  - [x] 🟩 Probado en Node con un `EdgeRuntime` falso.

- [x] 🟩 **Paso 5: Tests de la Regla 0 y de robustez** — 93 tests en 9 archivos.
  - [x] 🟩 `capturar()` < 1 ms (peor de 100, con errores de 1 MB) y sin red ni storage en el mismo tick.
  - [x] 🟩 Nunca lanza; un fallo propio no llega a `unhandledrejection` (ni al de Node) ni vuelve
    a entrar como evento.
  - [x] 🟩 Cola, colapso, tope por minuto, 60 KB, 413, 429 sin header, backoff y su reinicio, 401,
    `pagehide`, `visibilitychange`, no-op, React Query; servidor completo.
  - [x] 🟩 `scripts/tamano.mjs`: **4081 B gzip** de 4096 (quedan 15 B; se recortaron los textos de
    `debug`). `npm pack --dry-run`: `dist`, README, LICENSE y package.json.
  - [x] 🟩 Mutaciones: 16 cambios de comportamiento aplicados de a uno; los 16 rompen la suite.

- [x] 🟩 **Paso 6: README y CI**
  - [x] 🟩 `README.md` es el contrato, con ejemplos (navegador + React Query + `release` en
    Railway, edge, Node, `curl`, `app.run_job` con `net.http_post`) y qué NO hace. **El SQL de
    `app.run_job` no se ejecutó**: lo valida el piloto de Fratelli.
    *(29-sep: lo que corrió en el DEV de Fratelli es su migración `20260929130000_monitor_run_job.sql`,
    que parte de este ejemplo y le suma tres cosas: el `raise warning` que pide el spec, no mandar
    nada si falta `monitor_clave` en el vault —acá quedaría `'Bearer ' || NULL`— y `ubicacion` con el
    prefijo `cron `. Así probada, un `42883` llegó a finance y un `PT422` no encoló nada. **El README
    todavía no tiene esas tres cosas.**)* *(10-oct: el README copia esa migración, que corre en prod
    en Fratelli desde el 1-oct. Además suma el `revoke`, el `comment`, `pg_net`, el ejemplo de
    `huella_manual` (`cron:<función>`) y la huella v2 de finance (#99). Sale en la 0.1.1.)*
  - [x] 🟩 `.github/workflows/ci.yml`: en verde en eiaifactory/monitor#1 (mergeado el 2026-09-28).
  - [x] 🟩 `.github/workflows/publish.yml` escrito (con chequeo de que el tag coincide con la
    versión); se prueba recién en el paso 8.
    *(10-oct: la primera corrida, con el tag `v0.1.1`, falló en `npm publish` con un `E404`: el
    trusted publisher **no estaba creado** en npmjs.com, porque la 0.1.0 se había publicado a mano y
    nada lo había probado. Mariano lo creó con `eiaifactory/monitor`, `publish.yml`, sin environment
    y con permiso de `npm publish`. Re-corrida, publicó la 0.1.1 con provenance firmada, y npm la
    muestra como `latest`, con el README nuevo. El `NODE_AUTH_TOKEN: XXXXX-…` que se ve en el log es
    el relleno de `setup-node`, no la causa.)*

- [x] 🟩 **Paso 7: Contra finance de verdad** (2026-09-28, clave del ambiente fixture)
  - [x] 🟩 Servidor, en Node con el build: la primera respuesta se «perdió» a propósito y el
    reintento volvió `duplicados: 1`; en la base, el evento está una vez y los dos `throw` son un
    problema con `conteo 2`; la 503 llegó como `e2e-servidor: respondió 503`, sin el cuerpo, y
    la ruta sin query.
  - [x] 🟩 Navegador (Chromium de Playwright, página local con el build y un `QueryClient` real):
    `throw`, promesa rechazada, query y mutation llegaron con ruta, release, dispositivo, user
    agent y tipo; de la key, sólo el nombre; el PT402 no llegó; 200 `capturar` viajaron como 2
    eventos con `repeticiones`; `capturar` ≤ 0,2 ms. **Envío al irse: llega por `keepalive`**
    (1 s después, con la página ya en otra URL), también en un contexto limpio sin el preflight
    cacheado. Como la pestaña muere antes de la respuesta, la carga siguiente lo reenvía y finance
    lo cuenta como duplicado.
  - [x] 🟩 Finance bloqueado: página intacta, `capturar` en 0,2 ms, cola persistida, reintentos a
    +1, +2, +4 y +30 s; al desbloquear, un lote con `recibidos: 3, duplicados: 1` y la cola vacía.
  - Hallazgo del arnés, no del SDK: un loop de 200 `capturar` sincrónicos llenó el tope de 100
    crudos antes de que Chrome disparara un `throw` y un rechazo, que se perdieron. Es el freno de
    ráfaga; quedó documentado en el README.

- [x] 🟩 **Paso 8: Publicar v0.1.0 y cerrar**
  - [x] 🟩 Mariano: primera publicación y trusted publisher (paso 0).
  - [x] 🟩 `npm view @eiaifactory/monitor` (2026-09-28): 0.1.0, `latest`, MIT, 8 archivos, los dos
    `exports` con sus tipos; la integridad coincide con el tarball que armó Mariano. Instalado desde
    npm en una carpeta aparte, las dos entradas importan y exportan lo esperado.
  - [x] 🟩 Que `npm:@eiaifactory/monitor@0.1.0/deno` resuelve **en Supabase Edge**: lo prueba el
    primer deploy del piloto de Fratelli en staging (su plan).
    *(29-sep: el deploy de DEV de Fratelli —`pos-checkout`, `stock-adjust` y `admin-users` con
    `withHandler`, eiaifactory/sistema-mercado-fratelli#334— salió en verde, y las 12 respuestas sin
    sesión son idénticas a las de antes. Con sesión, un 400 y un 403 de negocio respondieron igual
    y no llegaron a finance, y un cobro y un ajuste normales anduvieron. **No se provocó una 5xx
    real de una edge**: que el `waitUntil` la entregue en Supabase Edge está probado en Node, no ahí.)*
  - [x] 🟩 PR en finance: `PLAN-MONITOR.md` marca el SDK hecho y linkeado, y suma al PR B
    `Access-Control-Expose-Headers: Retry-After` en `monitor-ingesta`.
    *(eiaifactory/eiaifactory-finance#89 —el plan— y #90 —el header, desplegado con la bandeja—.)*

## Pendiente conocido

- `npm audit`: esbuild 0.27.x (dependencia de tsup, sólo desarrollo) tiene un aviso bajo sobre su
  servidor de desarrollo en Windows, que acá no se usa. El arreglo está en 0.28.1 y tsup fija
  `^0.27`: se resuelve cuando tsup suba, o con un `overrides`.
- ~~**Un test de tiempos inestable en el CI**~~ **— resuelto el 10-oct, sin tocar el SDK.**
  «retorna en menos de 1 ms, aun con un error de 1 MB» falló dos veces ese día: timeout de 5 s en
  el push a `main`, y en el PR #5 midió 2,37 ms y arrastró al test de `requestIdleCallback`, que
  también dio timeout. *Causa:* el tiempo no se iba en `capturar` (0,005 ms de mediana) sino en el
  `flush()` del final, que procesaba 50 veces el error de 1 MB; cada vez la regex de email de
  `pii.ts` recorre un stack de 8 KB sin espacios y es cuadrática (44 ms en local, 4,4 a 5,7 s el
  test entero en el runner: hasta las corridas verdes estaban al borde de los 5 s). En el PR #5 el
  «peor de 100» midió al recolector de basura y al scheduler del runner, la aserción cortó antes
  del `flush()`, y el `setTimeout` real con esos 100 errores quedó vivo y bloqueó al test siguiente
  (reproducido en local: pasa de 3 a 2265 ms). Los «Failed to fetch» del log son el `debug` del
  test «sin console propio», con el `fetch` falso: no hay red real.
  *Ahora* los tests prueban la regla con timers falsos y sin reloj: `capturar` no lee el error (un
  `Proxy` anota cada lectura) ni serializa, y 100 capturas programan un solo `setTimeout(0)`; con
  `requestIdleCallback`, ningún timer lo procesa antes de que el navegador esté ocioso, y se pide
  con `timeout`. De 6 mutaciones del SDK, los nuevos detectan las 6 y los viejos 2. *Se pierde* la
  cota absoluta: un `capturar` que se vuelva lento sin leer el error ni hacer I/O no lo agarra
  ningún test (el viejo tampoco lo agarraba de forma confiable: medía ruido).
- ~~**La regex de email de la PII es cuadrática**~~ **— arreglada y publicada en la 0.1.2 el
  10-oct-2026.**
  `EMAIL` en `src/core/pii.ts` hacía backtracking O(n²) sobre una tira de `[A-Za-z0-9._%+-]` sin
  `@`: un stack de 8 KB así costaba 44 ms por evento en desktop, en el hilo principal, y como el
  evento se arma antes de colapsar, una ráfaga de 100 errores iguales bloqueaba ~4 s. Ahora la
  parte local va acotada a `{1,64}`, el máximo del RFC 5321: 1,8 ms con 8 KB, y 256 KB sin `@` en
  ~60 ms (antes, ~45 s; lo cubre un test de `pii.test.ts` que con la regex vieja da timeout). El
  dominio quedó sin tope: no hace falta para que sea lineal, y con el `{1,255}` que se había
  propuesto, un dominio más largo quedaba sin redactar entero. Lo que se resigna: de una parte
  local de más de 64 (inválida) queda visible el comienzo. «lotes de hasta 60 KB…»
  (`test/browser/envio.test.ts`) bajó de ~1 s a ~55 ms, y el navegador pesa 4086 B gzip de 4096.
  *(Verificado el 24-nov-2026: no falta nada de esto. El tag `v0.1.2` se publicó el 10-oct y npm
  la tiene. La ingesta de finance corre hoy la misma regex, con el `{1,64}`
  (`supabase/functions/_shared/monitor/pii.ts:25` en su `main`, idéntica carácter por carácter a la
  del SDK), aunque su PR #110 se cerró sin mergear y el arreglo entró por otro camino. Y Fratelli
  está en `^0.1.5`, no en la 0.1.0.)*

## 0.1.3 — qué función falló (Fase 1 del Monitor, 18-oct-2026)

Sale de `ANALISIS-MONITOR-FUNCION-QUE-FALLO.md` de finance (§5.5 O6 y §5.8 O7), con el alcance que
decidió Mariano el 17-oct.

- **`ubicacion` y `codigo` entran en `huellaLocal`.** El 08-oct, 85 respuestas 500 de 12 RPC
  distintas llegaron como 20 eventos: el mismo 57014 con el mismo frame colapsaba en uno, con el
  endpoint del primero. Ahora cada endpoint es su propio ítem, y dos códigos del mismo endpoint
  también. Es lo que separa la huella v3 de finance: si colapsaran acá, finance recibiría uno solo,
  con el código del primero.
  - El entry del navegador pasa de 4086 a 4093 B gzip de 4096, medido con el esbuild 0.27.7 del
    lock: +4 por `ubicacion` y +3 por `codigo`. El análisis daba +5 sólo con `ubicacion`, con 0.21.5.
    **Quedan 3 B de margen**: lo próximo que toque el entry dispara D7, la decisión del presupuesto.
  - Lo que quedó en la cola de una carga con la 0.1.2 tiene la huella vieja: no colapsa con lo
    nuevo y sale igual.
- **`marcarFalla(respuesta, { paso, codigo })`, sólo en `./deno`.** Es una `WeakMap<Response, Falla>`
  que lee `withHandler`, nunca el body ni un header.
  - El paso se valida con `^[A-Za-z_][\w.]{0,63}$`, que es lo que finance lee del mensaje. El
    código, con SQLSTATE o `PGRSTnnn`. Lo demás se descarta.
  - Un `PT4xx` en una 5xx no va en `codigo`: si fuera, `esEsperado` lo descartaría, y en 0.1.2 ese
    5xx se reportaba.
  - En Fratelli la llama `jsonError(…, falla)` de `_shared/http.ts`.

## Paquete H (20-oct-2026): no hubo 0.1.4

El paquete H del plan de seguridad del 20-oct (finance, `docs/historia/SPEC-MONITOR-ENDURECIMIENTO.md`)
pedía dos cambios también en el SDK:
- la ruta y el stack con `:id` en vez de uuids y números de 4+ dígitos (`src/core/normalizar.ts:83`);
- un filtro más estricto de las claves de `contexto` (`src/core/pii.ts:10`).

**Ninguno entra en el presupuesto.** Se midieron sobre el `dist/browser.js` real de la 0.1.3 (4093 B
gzip, con el mismo `gzipSync` nivel 9 de `scripts/tamano.mjs`, tope 4096):

| Cambio | Bytes gzip |
|---|---|
| Ruta con `:id` | +43 B |
| Regex de claves ampliada | +37 B |
| Los dos juntos | +78 B |

Por instrucción de Mariano («si no entra, sólo en finance»), los dos quedaron sólo en la segunda línea
(`supabase/functions/_shared/monitor/`): es la que decide qué se guarda, y ahí la lista de claves
quedó **cerrada**. Lo que se pierde: el id y la clave no permitida salen del dispositivo, y finance los
tira al llegar. D7 (el presupuesto del entry) no se tocó. El README del SDK cuenta el contrato tal como
lo aplica finance.

### Pendiente para la próxima versión: `procesar()`

Pedido de la sesión madre del Monitor, para anotarlo y no implementarlo salvo pedido de Mariano:
- **Optimizar `procesar()`:**
  - un `TextEncoder` de módulo;
  - una cota barata antes de codificar el contexto;
  - colapsar antes de armar el evento;
  - y, si hace falta, fraccionar `procesar()`.
- **Va junto con D7**, la decisión sobre el presupuesto del entry, que hoy tiene 3 B de margen.
- **El motivo (20-oct-2026):** la tormenta E100 a 10x da 52,0 ms en dev, y 54,0 ms con `contexto.accion`
  (O1), contra un corte de 50 ms. Mariano aceptó O1 con el criterio de cuánto suma contra la línea de base
  (+2,0 ms, +3,8 %) y pidió dejar anotada la optimización.

## 0.1.4 — el código puede ser un texto del programa (28-oct-2026)

Sale de `docs/historia/PLAN-MONITOR-CODIGO-TEXTO.md` de finance. No es el paquete H: aquel no entró.

- **`CODIGO` acepta también `[a-z][a-z0-9_]{0,63}`.** Cuando la IA no contesta, una edge de Fratelli
  (eiaifactory/sistema-mercado-fratelli#578) marca `{ paso: 'anthropic', codigo: 'timeout' }`. La 0.1.3
  lo tiraba sin avisar: el aviso llegaba como «respondió 502 en anthropic», con `codigo: '502'`, y
  todas las causas caían en el mismo problema de la bandeja.
  - Lo decidió Mariano: ampliar la regla una sola vez, así una causa nueva en cualquier cliente es
    sólo un texto nuevo en su código.
  - No abre un hueco: todo lo que cumple la regla nueva ya cumple la del paso, que viaja en el mensaje
    desde la 0.1.3 (primera letra dentro de `[A-Za-z_]`, el resto dentro de `[\w.]`, el mismo tope).
    Lo que no puede frenar, un `codigo: variable` con un dato con forma de identificador, es el mismo
    riesgo del paso: lo dicen el README y el comentario de `Falla.codigo`.
  - Un `pt403` en minúscula ahora es válido. El test que lo usaba como inválido pasa a `no-tool-use`.
    `esEsperado` sólo descarta los `PT4` en mayúscula, así que esa 5xx se sigue reportando.
- **Finance va primero.** Lee el formato nuevo desde el 28-oct (eiaifactory/eiaifactory-finance#132).
  Si el SDK hubiera salido antes, la tarjeta diría «Error no reconocido · HttpError».
- **Sólo cambia `./deno`.** `dist/browser.js` sale idéntico al de la 0.1.3, y el presupuesto del entry
  (3 B de margen) no se toca.
- **Siguen pendientes** la optimización de `procesar()` y D7, de la sección anterior.

## 0.1.5 — la falla de un tercero y el último intento (22-nov-2026)

Sale del paso 6 de `docs/historia/PLAN-MONITOR-TERCEROS.md` de finance (spec:
`SPEC-MONITOR-TERCEROS.md`). Finance ya acepta la marca: la clave de contexto `tercero`, la lista de
servicios y el vocabulario de códigos están en producción desde el 21/22-nov (eiaifactory/eiaifactory-finance#191 y #194).

- **`Falla` suma `tercero` y `final`.**
  - `tercero` es el servicio de afuera y viaja como `contexto.tercero`. Se valida con la regla del paso
    (`PASO`); si no la cumple, no viaja y el evento sale igual, como error.
  - Con `final: false`, `withHandler` devuelve la respuesta igual y **no la reporta**: el que reintenta
    va a volver a pedir. Sólo `false` apaga el reporte; sin `final`, o con cualquier otra cosa, se
    reporta. Vale para cualquier 5xx marcada, no sólo las de un tercero: lo decide quien reintenta.
  - En una 4xx, `tercero` no hace nada, como el resto de la marca.
- **`reportarTercero(monitor, { servicio, codigo, paso?, final? })`** para lo que `withHandler` no ve:
  el 429 que frena el día y se contesta 200, un 401/403 del servicio. Captura un error **sin `status`**
  (`name: 'TerceroError'`, `code` = el código): así `esEsperado` (`src/core/esperado.ts:20-21`) no
  descarta el 401/403, que finance deja como error de credencial. El mensaje es
  «<función>: <servicio> falló en <paso> (<código>)». Un código sin la forma de `CODIGO` no viaja, y un
  `PT4xx` queda sólo en el mensaje, como en `http5xx`. No toca el core.
- **El contrato con finance se probó contra su código real**, no sólo con los tests de acá: los eventos
  que arma el SDK pasaron por `validarLote` y `prepararEvento` de `supabase/functions/_shared/monitor/`
  (`origin/main` 1dba63f). El vocabulario va a Terceros con una sola huella por servicio y función, por
  `withHandler` y por `reportarTercero`; un `http_401` y un `http_403` dan la misma huella de
  credencial; con `tercero` y sin código queda como error; y una marca de la 0.1.4 sale igual que hoy.
- **Sólo cambia `./deno`.** `dist/browser.js` sale idéntico byte a byte al de la 0.1.4 (mismo sha256,
  4093 B gzip de 4096): los 3 B de margen y D7 no se tocan.
- **Compatible hacia atrás.** Un cliente con la 0.1.4 que sube a la 0.1.5 sin tocar su código manda lo
  mismo que antes: sin `tercero`, ningún evento cambia de forma, y sin `final`, todo se reporta.
- **Falta:** el tag `v0.1.5` (lo empuja Mariano: un push desde Claude Code no dispara `publish.yml`).
  La compuerta de los pasos 8, 9, 11 y 12 del plan de finance es que `npm view @eiaifactory/monitor@0.1.5`
  responda.
- **Siguen pendientes** la optimización de `procesar()` y D7.

## 0.1.6 — lo que tira una extensión del navegador no se reporta (21-dic-2026)

Origen: el problema 72b09fb3 de FretCL Middleware en producción. Una extensión del Edge de un
comercio fallaba cada 2,5 s en todas las pantallas del portal (`TypeError … reading 'M_ID'`, con todo
el stack en `chrome-extension://…/executors/200.js`). Llegaron 260 eventos de un solo dispositivo. El
robot lo dio por resuelto sin arreglo el 10-dic, y el build siguiente lo reabrió como regresión.
- **El hueco.** El SDK escucha `error` y `unhandledrejection` en `window`, que también reciben lo
  que inyecta una extensión. Y `ignorar` mira sólo el mensaje, así que el cliente no tenía cómo
  filtrarlo por el stack.
- **`deExtension(stack)`** (`src/core/esperado.ts`): da verdadero si el stack tiene al menos una URL y
  todas terminan en `extension://`. Eso cubre Chrome y Edge, Firefox y Safari. Basta una URL de otra
  cosa para que se reporte: una extensión que envuelve `fetch` deja su frame, pero el error es del
  bundle del sistema. Sin URLs no hay prueba, y también se reporta. Se aplica en `procesar()`, junto
  a `ignorar`, sobre el stack ya normalizado. Sólo lo usa el navegador.
- **D7: el presupuesto del entry pasa de 4096 a 4352 B gzip (4,25 KB), por decisión de Mariano.** El
  filtro más chico que se probó, dos regex, suma 40 B: `dist/browser.js` pasa de 4093 a 4133 B. Con
  4,25 KB quedan 219 B, que alcanzan también para los +78 B del paquete H si se retoma.
- **Compatible hacia atrás.** Sin cambio de API ni de contrato con finance. Lo único que cambia es
  que un evento cuyo stack es entero de extensión deja de salir del dispositivo.
- **Falta:** el tag `v0.1.6`, que lo empuja Mariano. Después, subir la versión en FretCL (con la
  línea `Monitor:` de 72b09fb3) y en los demás clientes.
- **Sigue pendiente** la optimización de `procesar()`.

## 0.2.0 — la entrada de uso (27-dic-2026)

Sale del paso 1 de `docs/historia/PLAN-MONITOR-USO.md` de finance (spec: `SPEC-MONITOR-USO.md`). Finance
arma en paralelo el endpoint `monitor-uso`, con la misma clave del Monitor.

- **Entrada nueva `./uso`** (`src/uso/index.ts`, `dist/uso.js`): `initUso`, `setUsuarioUso`,
  `limpiarUsuarioUso`, `visita`, `muestra`, `filtro`, `accion` y `flushUso`. Manda qué pantallas se
  abren y qué filtros se ven y se tocan. Sin clave o sin usuario no anota nada; un `@` en cualquier
  texto deja ese evento en el dispositivo. El contrato está en el README («Uso») y en
  `src/uso/contrato.ts`, copiado del plan de finance.
- **Presupuesto propio: 2.048 B gzip.** `scripts/tamano.mjs` mide las dos entradas, cada una con el
  suyo; el de errores (4.352 B) no se toca. Para entrar, la de uso:
  - no tiene una etapa ociosa aparte: cada llamada arma el evento en memoria y el storage (sesión,
    dispositivo), el filtro de `@`, las muestras repetidas y el envío corren juntos en el timer de
    envío (30 s, al juntar 20, o al irse);
  - le da a cada lote **una sola segunda oportunidad**: el reintento (429, red o 5xx) o las dos
    mitades de un 413;
  - lleva los números en `const enum` (el build los pone en su lugar) y loguea con `debug` sólo las
    respuestas;
  - no corta `release` (el sha corto entra en los 64 del contrato).
  Con todo eso pesa 2.041 B: quedan 7. Un cambio que la agrande tiene que sacar algo de otro lado.
- **La sesión guarda también el usuario** (`{ id, t, u }`). El plan decía `{ id, t }`: sin el usuario,
  la cajera que toma la caja que dejó otra seguía la sesión de la anterior, sin `entrada` propia.
- **La visita que llega antes que el usuario se anota cuando llega.** Los efectos de los hijos corren
  antes que los del provider: el `visita` de la primera pantalla llegaba antes que `setUsuarioUso` y
  se perdía. Ahora `setUsuarioUso` anota la pantalla actual si todavía no estaba anotada para esa persona.
- **`core/envio` se generalizó sin mover la entrada de errores.** `Envio` lleva `body` (el cuerpo tal
  cual) en vez de `eventos`, y `debug` es también por donde `./uso` lee el 202 (`activa`, `mapa`). Los
  dos nombres se eligieron midiendo: con `cuerpo` o con un `ver` nuevo, `dist/browser.js` crecía de 1 a
  4 B; así queda en 4.133 B gzip, lo mismo que la 0.1.6, y manda exactamente el mismo cuerpo. `./deno`
  sólo cambia el nombre del campo.
- **Compatible hacia atrás.** La entrada de errores y `./deno` no cambian de API ni de contrato.
- **Publicada** con el tag `v0.2.0` el 27-dic-2026.

## 0.2.1 — la entrada de uso se calla si finance no la tiene (27-dic-2026)

Lo pidió el coordinador antes de abrir los PR de Fratelli y Marín: si el `/promover` de un cliente llega
antes que `monitor-uso` a la producción de finance, el navegador le pega a una función que no existe.
Antes, un 404 descartaba ese lote y el SDK seguía mandando cada 30 s; un error de CORS (la función que
no existe no contesta el preflight) reintentaba cada lote una vez.

- **`404` apaga la entrada hasta la próxima carga**, como el `401`. Sin reintento.
- **Sin respuesta dos veces seguidas** (red caída, CORS o los 3 s del plazo, en el lote y en su
  reintento) también la apaga hasta la próxima carga: no junta nada sin conexión ni insiste. Un `5xx`
  no: ahí finance contestó, y el lote se pierde como antes.
- Nada de esto escribe en la consola (sin `debug`) ni deja un rechazo suelto: test en
  `test/uso/regla0.test.ts`. La consola del navegador igual muestra el pedido que falló: eso lo
  escribe el navegador, no el SDK.
- El presupuesto de `dist/uso.js` pasa de 2048 a 2112 B gzip (queda en 2072 B). `dist/browser.js` no
  cambia (4133 B).
- **Sigue valiendo el orden:** primero `monitor-uso` en la producción de finance, después el `/promover`
  del cliente. Esto es la red por si el orden falla.


## 0.2.2 — los errores de Safari anterior a 16.4 vuelven a llegar (28-dic-2026)

- **El hueco.** `deExtension` (0.1.6) usaba un lookbehind, que Safari no tiene hasta la 16.4. El build
  del cliente lo pasa a `new RegExp(…)`, así que la app no se rompe: la expresión lanza cada vez que se
  usa, el `try/catch` por evento de `procesar()` se lo traga y el error se descarta sin aviso. Se
  perdían casi todos los errores de esos navegadores: los que traen una URL en el stack. Desde la
  0.1.6 hasta la 0.2.1.
- **El arreglo.** Saca las URLs de extensión y mira si queda otra. Da lo mismo que antes en todos los
  casos.
- **La guarda.** `test/core/navegadores-viejos.test.ts` falla si alguna regex de `src/` usa lookbehind.
  Hasta acá la regla estaba sólo en el comentario de `pii.ts`, y Node los entiende: ningún test se
  enteraba.
- **Compatible hacia atrás.** Sin cambio de API ni de contrato. `dist/browser.js` queda en 4138 B gzip
  y `dist/uso.js` no cambia.
- **Falta:** subir la versión en cada cliente que esté entre la 0.1.6 y la 0.2.1.
