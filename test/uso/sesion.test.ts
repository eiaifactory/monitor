import { describe, expect, it, vi } from 'vitest';
import { CLAVE, MIN, RELEASE, T0, URL_PRUEBA, USUARIO, cargarUso, eventos, fetchMock, iniciado, tipos } from './ayuda';

const OTRA = { id: '7c1e0000-0000-4000-8000-0000000000b7', rol: 'encargada' };

describe('sin clave, sin init o sin usuario no se anota nada', () => {
  it('sin usuario no manda nada, ni toca el storage', async () => {
    const uso = await iniciado({}, null);
    uso.visita('/ventas');
    uso.muestra('Estado');
    uso.filtro('Estado');
    uso.accion('Exportar');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('después de limpiarUsuarioUso tampoco', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    uso.limpiarUsuarioUso();
    uso.visita('/login');
    uso.accion('Entrar');
    await uso.flushUso();
    expect(tipos()).toEqual(['entrada', 'visita']);
  });

  it('sin clave es un no-op para siempre: un init posterior con clave no lo prende', async () => {
    const uso = await cargarUso();
    uso.initUso({ clave: undefined });
    uso.initUso({ clave: CLAVE, url: URL_PRUEBA });
    uso.setUsuarioUso(USUARIO);
    uso.visita('/ventas');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sin initUso, nada', async () => {
    const uso = await cargarUso();
    uso.setUsuarioUso(USUARIO);
    uso.visita('/ventas');
    uso.accion('Exportar');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fuera del navegador (sin document: SSR, Deno) no instala nada ni lanza', async () => {
    vi.stubGlobal('document', undefined);
    const uso = await cargarUso();
    expect(() => uso.initUso({ clave: CLAVE, url: URL_PRUEBA })).not.toThrow();
    uso.setUsuarioUso(USUARIO);
    uso.visita('/ventas');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sesión y dispositivo', () => {
  it('una entrada al empezar, con la pantalla; todo lo demás va con la misma sesión', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    uso.visita('/caja', 'cobrar');
    uso.filtro('Medio de pago');
    await uso.flushUso();
    const [entrada, v1, v2, f] = eventos();
    expect(tipos()).toEqual(['entrada', 'visita', 'visita', 'filtro']);
    expect(entrada).toEqual({
      id_externo: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
      tipo: 'entrada',
      ocurrido_at: new Date(T0).toISOString(),
      pantalla: '/ventas',
      usuario_id: USUARIO.id,
      rol: 'cajero',
      sesion_id: expect.any(String),
      dispositivo_id: expect.any(String),
      release: RELEASE,
      fuente: 'navegador',
    });
    expect(v1).toMatchObject({ tipo: 'visita', pantalla: '/ventas' });
    expect(v1.pestana).toBeUndefined();
    expect(v2).toMatchObject({ tipo: 'visita', pantalla: '/caja', pestana: 'cobrar' });
    // El filtro va con la pantalla (y la pestaña) de la última visita.
    expect(f).toMatchObject({ tipo: 'filtro', nombre: 'Medio de pago', pantalla: '/caja', pestana: 'cobrar' });
    expect(new Set(eventos().map((e) => e.sesion_id))).toEqual(new Set([entrada.sesion_id]));
    expect(new Set(eventos().map((e) => e.id_externo)).size).toBe(4);
  });

  it('la sesión se guarda en eiai_uso_sesion con su última actividad, y cada evento la mueve', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    const [entrada] = eventos();
    expect(JSON.parse(localStorage.getItem('eiai_uso_sesion')!)).toEqual({ id: entrada.sesion_id, t: T0, u: USUARIO.id });
    await vi.advanceTimersByTimeAsync(5 * MIN);
    uso.accion('Exportar');
    await uso.flushUso();
    expect(JSON.parse(localStorage.getItem('eiai_uso_sesion')!).t).toBe(T0 + 5 * MIN);
  });

  it('el dispositivo es el de la entrada de errores (eiai_monitor_dispositivo); si no hay, lo crea', async () => {
    localStorage.setItem('eiai_monitor_dispositivo', '0b1e0000-0000-4000-8000-000000000001');
    let uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    expect(eventos()[0].dispositivo_id).toBe('0b1e0000-0000-4000-8000-000000000001');

    localStorage.clear();
    uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    const creado = eventos()[eventos().length - 1].dispositivo_id;
    expect(creado).toMatch(/^[\da-f-]{36}$/);
    expect(localStorage.getItem('eiai_monitor_dispositivo')).toBe(creado);
  });

  it('tras 30 min sin actividad arranca otra sesión, con su entrada', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(30 * MIN); // justo 30: sigue
    uso.visita('/caja');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(30 * MIN + 1);
    uso.visita('/ventas');
    await uso.flushUso();
    expect(tipos()).toEqual(['entrada', 'visita', 'visita', 'entrada', 'visita']);
    const s = eventos().map((e) => e.sesion_id);
    expect(s[2]).toBe(s[0]);
    expect(s[3]).not.toBe(s[0]);
    expect(s[4]).toBe(s[3]);
    expect(eventos()[3]).toMatchObject({ tipo: 'entrada', pantalla: '/ventas', ocurrido_at: new Date(T0 + 60 * MIN + 1).toISOString() });
  });

  it('recargar la página no es entrar de nuevo: la sesión sigue', async () => {
    let uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    await vi.advanceTimersByTimeAsync(10 * MIN);
    uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    expect(tipos()).toEqual(['entrada', 'visita', 'visita']);
    expect(new Set(eventos().map((e) => e.sesion_id)).size).toBe(1);
  });

  it('otra persona en el mismo dispositivo arranca su propia sesión, en la pantalla en que está', async () => {
    const uso = await iniciado();
    uso.visita('/caja');
    uso.limpiarUsuarioUso();
    uso.setUsuarioUso(OTRA);
    await uso.flushUso();
    const [e1, v1, e2, v2] = eventos();
    expect(tipos()).toEqual(['entrada', 'visita', 'entrada', 'visita']);
    expect([e1.usuario_id, v1.usuario_id]).toEqual([USUARIO.id, USUARIO.id]);
    expect(e2).toMatchObject({ usuario_id: OTRA.id, rol: 'encargada', pantalla: '/caja' });
    expect(v2).toMatchObject({ usuario_id: OTRA.id, pantalla: '/caja' });
    expect(e2.sesion_id).not.toBe(e1.sesion_id);
  });

  it('una sesión guardada ilegible no rompe nada: arranca una nueva', async () => {
    localStorage.setItem('eiai_uso_sesion', '{no es json');
    const uso = await iniciado();
    uso.visita('/ventas');
    await uso.flushUso();
    expect(tipos()).toEqual(['entrada', 'visita']);
  });
});

describe('antirruido', () => {
  it('la visita que llega antes que el usuario se anota cuando llega el usuario (y el doble efecto no la repite)', async () => {
    const uso = await iniciado({}, null);
    uso.visita('/ventas');
    uso.setUsuarioUso(USUARIO);
    uso.setUsuarioUso({ ...USUARIO }); // el mismo id otra vez: nada
    uso.visita('/ventas'); // StrictMode
    await uso.flushUso();
    expect(tipos()).toEqual(['entrada', 'visita']);
    expect(eventos()[1].pantalla).toBe('/ventas');
  });

  it('una visita igual a la anterior dentro de 2 s no viaja (React StrictMode)', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    uso.visita('/ventas');
    await vi.advanceTimersByTimeAsync(1999);
    uso.visita('/ventas');
    uso.visita('/ventas', 'resumen'); // otra pestaña: viaja
    uso.visita('/ventas', 'resumen');
    await vi.advanceTimersByTimeAsync(2000);
    uso.visita('/ventas', 'resumen'); // pasaron 2 s: viaja
    uso.visita('/caja');
    uso.visita('/ventas', 'resumen'); // la anterior fue otra: viaja
    await uso.flushUso();
    const visitas = eventos().filter((e) => e.tipo === 'visita').map((e) => [e.pantalla, e.pestana ?? null]);
    expect(visitas).toEqual([
      ['/ventas', null],
      ['/ventas', 'resumen'],
      ['/ventas', 'resumen'],
      ['/caja', null],
      ['/ventas', 'resumen'],
    ]);
  });

  it('muestra: una vez por sesión, pantalla y nombre; filtro y accion, todas', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    uso.muestra('Estado');
    uso.muestra('Estado');
    uso.muestra('Local');
    uso.filtro('Estado');
    uso.filtro('Estado');
    uso.accion('Exportar');
    uso.accion('Exportar');
    await uso.flushUso();
    uso.visita('/caja');
    uso.muestra('Estado'); // otra pantalla: viaja
    uso.visita('/ventas');
    uso.muestra('Estado'); // ya se mostró en esta sesión y pantalla: no
    await uso.flushUso();
    const muestras = () => eventos().filter((e) => e.tipo === 'muestra').map((e) => `${e.pantalla} ${e.nombre}`);
    expect(muestras()).toEqual(['/ventas Estado', '/ventas Local', '/caja Estado']);
    expect(tipos().filter((t) => t === 'filtro')).toHaveLength(2);
    expect(tipos().filter((t) => t === 'accion')).toHaveLength(2);

    // Sesión nueva: se vuelve a mostrar.
    await vi.advanceTimersByTimeAsync(31 * MIN);
    uso.visita('/ventas');
    uso.muestra('Estado');
    await uso.flushUso();
    expect(muestras()).toEqual(['/ventas Estado', '/ventas Local', '/caja Estado', '/ventas Estado']);
  });
});

describe('privacidad', () => {
  it('un evento con @ en cualquier texto no viaja; los demás sí', async () => {
    const uso = await iniciado();
    uso.visita('/ventas');
    uso.accion('Mandar a juan@correo.com');
    uso.filtro('Cliente: ana@x.com');
    uso.accion('Exportar');
    uso.visita('/perfil/juan@correo.com');
    uso.muestra('Estado'); // en una pantalla con @: tampoco
    await uso.flushUso();
    expect(eventos().map((e) => e.nombre ?? e.tipo)).toEqual(['entrada', 'visita', 'Exportar']);
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('@');
  });

  it('un usuario_id con @ no manda nada, ni abre sesión', async () => {
    const uso = await iniciado({}, { id: 'juan@correo.com', rol: 'cajero' });
    uso.visita('/ventas');
    uso.accion('Exportar');
    await uso.flushUso();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem('eiai_uso_sesion')).toBeNull();
  });

  it('un rol o un release con @ tampoco', async () => {
    let uso = await iniciado({}, { id: USUARIO.id, rol: 'admin@empresa.com' });
    uso.visita('/ventas');
    await uso.flushUso();
    uso = await iniciado({ release: 'build@ana' });
    uso.visita('/ventas');
    await uso.flushUso();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('corta cada texto a su tope del contrato', async () => {
    const uso = await iniciado({}, { id: 'u'.repeat(100), rol: 'r'.repeat(100) });
    uso.visita('/' + 'p'.repeat(300), 't'.repeat(100));
    uso.accion('n'.repeat(200));
    await uso.flushUso();
    const accion = eventos().find((e) => e.tipo === 'accion')!;
    expect(accion.pantalla).toHaveLength(200);
    expect(accion.pestana).toHaveLength(60);
    expect(accion.nombre).toHaveLength(80);
    expect(accion.usuario_id).toHaveLength(64);
    expect(accion.rol).toHaveLength(64);
  });
});
