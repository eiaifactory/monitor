# Análisis de la entrada `./uso` (v0.2.2)

**Fecha:** 30-dic-2026 · **Estado:** borrador para revisar.
**Cómo se hizo:** lectura del código y una prueba del SDK compilado contra un servidor simulado.

## Veredicto

La entrada de uso cumple la Regla 0: una falla de la medición no frena al usuario. Hay dos cosas para corregir, y la primera cambia los números: después de un corte corto, la pestaña deja de medir.

## Cómo funciona

- Es una entrada aparte dentro del mismo paquete, con su propio tamaño, su propio endpoint y su propia cuota. No carga ni toca el reporte de errores.
- Junta los eventos en memoria y los manda cada 30 s, al llegar a 20 o cuando la página se oculta. Va en lotes de hasta 50.
- La cola guarda 200 eventos como máximo.
- Descarta cualquier evento que contenga un email.
- Cada envío espera 3 s y se reintenta una sola vez.

## Qué pasa si falla (medido)

| Caso | Qué hace | ¿Lo nota el usuario? |
| --- | --- | --- |
| Servicio caído | 2 intentos en 2 s, en segundo plano, y se apaga | No |
| Servicio colgado | 2 intentos en 8 s, en segundo plano, y se apaga | No |
| Respuesta 500 | 2 intentos, pierde ese lote y sigue midiendo | No |
| Storage bloqueado | Mide igual | No |

Registrar un evento tarda menos de 0,01 ms en el p99. Hubo cero excepciones y cero promesas sin atajar. No se probó en teléfonos lentos.

## Correcciones

### 1. Se calla hasta recargar después de un corte corto

**Dónde:** `src/uso/index.ts`, `subir()` y `apagar()`.

Si un lote no recibe respuesta dos veces seguidas, `apagar()` vacía la cola y no vuelve a medir hasta la próxima carga. Es a propósito, para no insistirle a un servidor que todavía no tiene la función. Pero una pestaña puede quedar abierta todo el día, y un corte de 8 s se ve como falta de uso. En la prueba, con el servicio de vuelta, llegaron 0 eventos.

**Propuesta:** ante dos envíos sin respuesta, pausar 5 a 10 minutos y volver a probar con el evento siguiente. Dejar el apagado definitivo para 401, 404 y `activa: false`.

**Prueba que lo cubre:** servicio caído, dos intentos, pasa la pausa, servicio de vuelta: el evento siguiente llega.

### 2. Las muestras se repiten al recargar

**Dónde:** `src/uso/index.ts`, `vistas`.

El README dice que una muestra se manda una vez por sesión. `vistas` vive en memoria, así que cada recarga la vuelve a mandar. En la prueba, tres cargas de la misma sesión mandaron tres.

**Propuesta:** guardar `vistas` junto a la sesión, en el storage.

## Lo que no hace falta

Del lado del navegador no hacen falta otra librería, otra cola ni otro paquete: los envíos ya van por lotes y en segundo plano. Tampoco hay que tocar el SDK si cambia el servidor que recibe, porque la dirección ya se configura con `url`.
