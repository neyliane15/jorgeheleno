import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, hashToken, MAX_VALUE_BYTES } from '../lib/handler.js';
import { createNota } from '../lib/nota.js';
import { createFakeDeps, createFakeNota } from './fakes.js';

const ADM = 'chefe@jh.com';
const ADM2 = 'outro.adm@jh.com';
const DAY = 86400000;

async function setup({ env = {}, nota } = {}) {
  const deps = createFakeDeps({ env: { ADMIN_EMAILS: ` ${ADM.toUpperCase()} , ${ADM2}`, ...env }, nota });
  const handle = createHandler(deps);
  const call = (body, tok) =>
    handle({ method: 'POST', headers: tok ? { authorization: 'Bearer ' + tok } : {}, body });
  const ok = async (body, tok) => {
    const r = await call(body, tok);
    assert.equal(r.status, 200, `${body.op} ${body.path || ''} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await deps.auth.addUser(ADM, 'admin123');
  await deps.auth.addUser(ADM2, 'admin456');
  const adm = await ok({ op: 'login', email: ADM, password: 'admin123' });
  const cli = await ok({ op: 'register', email: 'Cliente@Mail.com ', password: 'abcdef' });
  const cli2 = await ok({ op: 'register', email: 'c2@mail.com', password: 'abcdef' });
  return { deps, handle, call, ok, adm, cli, cli2 };
}

describe('auth e sessão', () => {
  test('register/login/me/ver', async () => {
    const { call, ok, cli, adm } = await setup();
    assert.match(cli.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(cli.email, 'cliente@mail.com');
    assert.ok(cli.uid);
    const me = await ok({ op: 'me' }, cli.token);
    assert.deepEqual(me, { uid: cli.uid, email: 'cliente@mail.com', admin: false });
    assert.equal((await ok({ op: 'me' }, adm.token)).admin, true);

    const l = await ok({ op: 'login', email: 'CLIENTE@mail.com', password: 'abcdef' });
    assert.equal(l.uid, cli.uid);
    assert.notEqual(l.token, cli.token);

    const v1 = (await ok({ op: 'ver' }, cli.token)).v;
    assert.equal(typeof v1, 'string');
    await ok({ op: 'set', path: 'master/main', value: { data: '{}' } }, adm.token);
    const v2 = (await ok({ op: 'ver' }, cli.token)).v;
    assert.notEqual(v1, v2);

    const bad = await call({ op: 'login', email: 'cliente@mail.com', password: 'errada' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'INVALID_LOGIN_CREDENTIALS');
    const none = await call({ op: 'login', email: '', password: '' });
    assert.equal(none.body.code, 'INVALID_LOGIN_CREDENTIALS');
  });

  test('token guardado só como sha256', async () => {
    const { deps, cli } = await setup();
    assert.ok(deps.store.sessions.has(hashToken(cli.token)));
    assert.ok(!deps.store.sessions.has(cli.token));
  });

  test('sem token / token inválido / expirado → 401 unauthenticated', async () => {
    const { deps, call, cli } = await setup();
    for (const op of ['me', 'ver', 'get', 'set', 'update', 'del', 'nota']) {
      const r = await call({ op, path: 'master' });
      assert.equal(r.status, 401, op);
      assert.equal(r.body.code, 'unauthenticated');
    }
    assert.equal((await call({ op: 'me' }, 'x'.repeat(43))).status, 401);
    assert.equal(
      (await deps.store.getSession(hashToken(cli.token))).expiresAt,
      deps.clock.now() + 30 * DAY,
    );
    deps.clock.advance(31 * DAY);
    const r = await call({ op: 'me' }, cli.token);
    assert.equal(r.status, 401);
    assert.equal(r.body.code, 'unauthenticated');
    assert.equal(deps.store.sessions.has(hashToken(cli.token)), false, 'sessão vencida é apagada');
  });

  test('renovação deslizante e limpeza no login', async () => {
    const { deps, ok, call, cli, cli2 } = await setup({ env: { SESSION_DAYS: '10' } });
    const h = hashToken(cli.token);
    const t0 = deps.clock.now();
    deps.clock.advance(DAY / 2);
    await ok({ op: 'me' }, cli.token);
    assert.equal(deps.store.sessions.get(h).expiresAt, t0 + 10 * DAY, 'menos de 1 dia: não renova');
    deps.clock.advance(DAY);
    await ok({ op: 'me' }, cli.token);
    assert.equal(deps.store.sessions.get(h).expiresAt, deps.clock.now() + 10 * DAY, 'renovou');
    // cli2 não usa por 11 dias → expira; login de outro usuário limpa
    deps.clock.advance(9.5 * DAY);
    assert.ok(deps.store.sessions.has(hashToken(cli2.token)));
    await ok({ op: 'login', email: 'cliente@mail.com', password: 'abcdef' });
    assert.ok(!deps.store.sessions.has(hashToken(cli2.token)));
    assert.equal((await call({ op: 'me' }, cli2.token)).status, 401);
    await ok({ op: 'me' }, cli.token); // ainda viva pela renovação
  });

  test('cadastro: admin bloqueado, senha fraca, duplicado, desativado', async () => {
    const { call } = await setup();
    let r = await call({ op: 'register', email: ' Chefe@JH.com', password: 'qualquer1' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'EMAIL_EXISTS');
    r = await call({ op: 'register', email: 'outro.adm@jh.com', password: 'qualquer1' });
    assert.equal(r.body.code, 'EMAIL_EXISTS');
    r = await call({ op: 'register', email: 'novo@x.com', password: '12345' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'WEAK_PASSWORD');
    r = await call({ op: 'register', email: 'CLIENTE@mail.com', password: 'abcdef' });
    assert.equal(r.body.code, 'EMAIL_EXISTS');
    r = await call({ op: 'register', email: 'sem-arroba', password: 'abcdef' });
    assert.equal(r.body.code, 'INVALID_EMAIL');

    const off = await setup({ env: { ALLOW_SIGNUP: 'false' } }).catch((e) => e);
    assert.ok(off instanceof Error, 'setup registra cliente; com signup desligado deve falhar');
    const deps = createFakeDeps({ env: { ADMIN_EMAILS: ADM, ALLOW_SIGNUP: 'FALSE' } });
    const h = createHandler(deps);
    r = await h({ method: 'POST', headers: {}, body: { op: 'register', email: 'a@b.com', password: 'abcdef' } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'signup-disabled');
  });

  test('cadastro: e-mail não-ASCII recusado; e-mail admin devolvido pelo auth não abre sessão', async () => {
    const { deps, call } = await setup();
    // "İ" (U+0130): em JS vira "i̇", no Go do Supabase Auth vira "i" → "admin@jh.com" seria admin.
    const r = await call({ op: 'register', email: 'adm\u0130n@jh.com', password: 'abcdef' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'INVALID_EMAIL');
    // auth que normaliza para o e-mail do admin (simula o comportamento do Go)
    deps.auth.createUser = async () => ({ uid: 'u-x', email: ADM });
    const r2 = await call({ op: 'register', email: 'qualquer@x.com', password: 'abcdef' });
    assert.equal(r2.status, 400);
    assert.equal(r2.body.code, 'EMAIL_EXISTS');
    assert.ok(![...deps.store.sessions.values()].some((s) => s.userId === 'u-x'));
  });

  test('cadastro: conta criada com e-mail admin é apagada (não pode virar login de admin)', async () => {
    const { deps, call } = await setup();
    // simula o auth gravando o e-mail de um admin que ainda não existe no Supabase
    const ADM3 = 'novo.adm@jh.com';
    const deps2 = createFakeDeps({ env: { ADMIN_EMAILS: ADM3 } });
    const real = deps2.auth.createUser.bind(deps2.auth);
    deps2.auth.createUser = async (e, pw) => real(ADM3, pw);
    const h = createHandler(deps2);
    const r = await h({ method: 'POST', body: { op: 'register', email: 'quase@jh.com', password: 'abcdef' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'EMAIL_EXISTS');
    assert.equal(deps2.auth.users.has(ADM3), false);
    const l = await h({ method: 'POST', body: { op: 'login', email: ADM3, password: 'abcdef' } });
    assert.equal(l.status, 400);
    assert.equal(l.body.code, 'INVALID_LOGIN_CREDENTIALS');
    // falha ao apagar não abre sessão
    deps.auth.createUser = async () => ({ uid: 'u-y', email: ADM });
    deps.auth.deleteUser = async () => { throw new Error('rede'); };
    const err = console.error;
    console.error = () => {};
    try {
      const r2 = await call({ op: 'register', email: 'outro@x.com', password: 'abcdef' });
      assert.equal(r2.body.code, 'EMAIL_EXISTS');
    } finally {
      console.error = err;
    }
    assert.ok(![...deps.store.sessions.values()].some((s) => s.userId === 'u-y'));
  });

  test('TOO_MANY_ATTEMPTS do auth é repassado', async () => {
    const deps = createFakeDeps({ env: { ADMIN_EMAILS: ADM } });
    deps.auth.signIn = async () => {
      const { ApiError } = await import('../lib/errors.js');
      throw new ApiError(429, 'TOO_MANY_ATTEMPTS_TRY_LATER', 'Muitas tentativas.');
    };
    const r = await createHandler(deps)({ method: 'POST', body: { op: 'login', email: 'a@b.com', password: 'x' } });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'TOO_MANY_ATTEMPTS_TRY_LATER');
  });
});

describe('requisições malformadas', () => {
  test('método, corpo, op, path', async () => {
    const { handle, call, cli, adm } = await setup();
    assert.equal((await handle({ method: 'GET', headers: {}, body: { op: 'me' } })).status, 405);
    assert.equal((await handle({ method: 'POST', headers: {}, body: null })).status, 400);
    assert.equal((await handle({ method: 'POST', headers: {}, body: [] })).status, 400);
    const u = await call({ op: 'xyz' }, cli.token);
    assert.equal(u.status, 400);
    assert.equal(u.body.code, 'invalid-argument');
    const badPaths = [
      undefined, '', 'master/', '/master', 'outros', 'master/a/b', 'master/a b', 'master/ç',
      'master/' + 'a'.repeat(65), 'clients/..', 'Master', 'shared/x.y', 'master/a/',
    ];
    for (const path of badPaths) {
      for (const op of ['get', 'set', 'update', 'del']) {
        const r = await call({ op, path, value: { a: 1 } }, adm.token);
        assert.equal(r.status, 400, `${op} ${path}`);
        assert.equal(r.body.code, 'invalid-argument');
      }
    }
    const okPath = await call({ op: 'get', path: 'master/' + 'a'.repeat(64) }, adm.token);
    assert.equal(okPath.status, 200);
    assert.equal(okPath.body.value, null);
  });

  test('value precisa ser objeto; máx. 2 MB', async () => {
    const { call, ok, adm } = await setup();
    for (const value of [null, [], [1], 'x', 3, true, undefined]) {
      for (const op of ['set', 'update']) {
        const r = await call({ op, path: 'master/main', value }, adm.token);
        assert.equal(r.status, 400, `${op} ${JSON.stringify(value)}`);
      }
    }
    const big = { data: 'x'.repeat(MAX_VALUE_BYTES) };
    const r = await call({ op: 'set', path: 'master/main', value: big }, adm.token);
    assert.equal(r.status, 413);
    assert.equal(r.body.code, 'too-large');
    // multibyte conta em bytes
    const r2 = await call({ op: 'update', path: 'master/main', value: { d: 'é'.repeat(MAX_VALUE_BYTES / 2) } }, adm.token);
    assert.equal(r2.status, 413);
    await ok({ op: 'set', path: 'master/main', value: { data: 'x'.repeat(MAX_VALUE_BYTES - 20) } }, adm.token);
  });

  test('erro inesperado do store → 500 internal sem vazar detalhes', async () => {
    const { deps, call, adm } = await setup();
    deps.store.getDoc = async () => {
      throw new Error('segredo do banco');
    };
    const orig = console.error;
    console.error = () => {};
    try {
      const r = await call({ op: 'get', path: 'master/main' }, adm.token);
      assert.equal(r.status, 500);
      assert.equal(r.body.code, 'internal');
      assert.ok(!JSON.stringify(r.body).includes('segredo'));
    } finally {
      console.error = orig;
    }
  });
});

describe('matriz de autorização (§3)', () => {
  test('master', async () => {
    const { call, ok, adm, cli } = await setup();
    await ok({ op: 'set', path: 'master/main', value: { data: 'A', t: 1 } }, adm.token);
    await ok({ op: 'update', path: 'master/abc1234', value: { data: 'B' } }, adm.token);
    assert.deepEqual((await ok({ op: 'get', path: 'master' }, adm.token)).value, {
      main: { data: 'A', t: 1 },
      abc1234: { data: 'B' },
    });
    assert.deepEqual((await ok({ op: 'get', path: 'master/main' }, adm.token)).value, { data: 'A', t: 1 });
    for (const [op, path] of [
      ['get', 'master'], ['get', 'master/main'], ['set', 'master/main'], ['update', 'master/main'], ['del', 'master/main'],
    ]) {
      const r = await call({ op, path, value: { x: 1 } }, cli.token);
      assert.equal(r.status, 403, `cliente ${op} ${path}`);
      assert.equal(r.body.code, 'permission-denied');
    }
    for (const op of ['set', 'update', 'del']) {
      assert.equal((await call({ op, path: 'master', value: { x: 1 } }, adm.token)).status, 400, `admin ${op} coleção`);
    }
    await ok({ op: 'del', path: 'master/abc1234' }, adm.token);
    assert.deepEqual(Object.keys((await ok({ op: 'get', path: 'master' }, adm.token)).value), ['main']);
    await ok({ op: 'del', path: 'master/naoexiste' }, adm.token);
  });

  test('shared', async () => {
    const { call, ok, adm, cli, cli2 } = await setup();
    await ok({ op: 'set', path: 'shared/w1', value: { name: 'P', owner: 'hacker@x.com', to: ['CLIENTE@mail.com'], data: '{}', t: 1 } }, adm.token);
    await ok({ op: 'set', path: 'shared/w2', value: { name: 'T', to: ['todos'], data: '{}', t: 1 } }, adm.token);
    await ok({ op: 'set', path: 'shared/w3', value: { name: 'X', to: ['outro@x.com'], data: '{}', t: 1 } }, adm.token);
    await ok({ op: 'set', path: 'shared/w4', value: { name: 'semto', data: '{}' } }, adm.token);

    // set força owner = e-mail da sessão
    const w1 = (await ok({ op: 'get', path: 'shared/w1' }, adm.token)).value;
    assert.equal(w1.owner, ADM);
    assert.equal((await ok({ op: 'get', path: 'shared/w4' }, adm.token)).value.owner, ADM);

    // admin vê tudo
    assert.deepEqual(Object.keys((await ok({ op: 'get', path: 'shared' }, adm.token)).value).sort(), ['w1', 'w2', 'w3', 'w4']);
    // cliente vê só os seus + "todos"
    assert.deepEqual(Object.keys((await ok({ op: 'get', path: 'shared' }, cli.token)).value).sort(), ['w1', 'w2']);
    assert.deepEqual(Object.keys((await ok({ op: 'get', path: 'shared' }, cli2.token)).value).sort(), ['w2']);
    assert.equal((await ok({ op: 'get', path: 'shared/w1' }, cli.token)).value.name, 'P');
    assert.equal((await ok({ op: 'get', path: 'shared/w1' }, cli2.token)).value, null);
    assert.equal((await ok({ op: 'get', path: 'shared/w3' }, cli.token)).value, null);
    assert.equal((await ok({ op: 'get', path: 'shared/nada' }, cli.token)).value, null);

    // cliente não escreve nem apaga
    for (const op of ['set', 'update', 'del']) {
      const r = await call({ op, path: 'shared/w1', value: { to: ['todos'] } }, cli.token);
      assert.equal(r.status, 403, `cliente ${op}`);
    }
    for (const op of ['set', 'update', 'del']) {
      assert.equal((await call({ op, path: 'shared', value: { x: 1 } }, adm.token)).status, 400);
    }

    // update (merge) do admin preserva owner e campos
    await ok({ op: 'update', path: 'shared/w1', value: { to: [] } }, adm.token);
    const w1b = (await ok({ op: 'get', path: 'shared/w1' }, adm.token)).value;
    assert.deepEqual(w1b, { name: 'P', owner: ADM, to: [], data: '{}', t: 1 });
    assert.equal((await ok({ op: 'get', path: 'shared/w1' }, cli.token)).value, null);

    await ok({ op: 'del', path: 'shared/w2' }, adm.token);
    assert.deepEqual((await ok({ op: 'get', path: 'shared' }, cli2.token)).value, {});
  });

  test('clients', async () => {
    const { deps, call, ok, adm, cli, cli2 } = await setup();
    const p = 'clients/' + cli.uid;
    // o próprio cliente grava; email forçado
    await ok({ op: 'set', path: p, value: { email: 'falso@x.com', prices: { Arroz: { p: 5, t: 1 } }, log: [1], t: 1 } }, cli.token);
    assert.equal((await ok({ op: 'get', path: p }, cli.token)).value.email, 'cliente@mail.com');
    assert.equal(deps.store.docs.get(p).ownerId, cli.uid);
    await ok({ op: 'update', path: p, value: { email: 'falso2@x.com', t: 2 } }, cli.token);
    assert.deepEqual((await ok({ op: 'get', path: p }, cli.token)).value, {
      email: 'cliente@mail.com', prices: { Arroz: { p: 5, t: 1 } }, log: [], t: 2, // item não-objeto descartado
    });
    // admin lê doc e coleção
    assert.equal((await ok({ op: 'get', path: p }, adm.token)).value.t, 2);
    assert.deepEqual(Object.keys((await ok({ op: 'get', path: 'clients' }, adm.token)).value), [cli.uid]);
    // outro cliente não lê, não grava, não apaga; não lista
    assert.equal((await call({ op: 'get', path: p }, cli2.token)).status, 403);
    assert.equal((await call({ op: 'set', path: p, value: { a: 1 } }, cli2.token)).status, 403);
    assert.equal((await call({ op: 'update', path: p, value: { a: 1 } }, cli2.token)).status, 403);
    assert.equal((await call({ op: 'del', path: p }, cli2.token)).status, 403);
    assert.equal((await call({ op: 'get', path: 'clients' }, cli.token)).status, 403);
    // admin NÃO grava no doc de cliente (só id == uid)
    assert.equal((await call({ op: 'set', path: p, value: { a: 1 } }, adm.token)).status, 403);
    assert.equal((await call({ op: 'update', path: p, value: { a: 1 } }, adm.token)).status, 403);
    // admin grava o próprio doc de cliente (id == uid dele)
    await ok({ op: 'set', path: 'clients/' + adm.uid, value: { prices: {} } }, adm.token);
    assert.equal((await ok({ op: 'get', path: 'clients/' + adm.uid }, adm.token)).value.email, ADM);
    // coleção → 400
    for (const op of ['set', 'update', 'del']) {
      assert.equal((await call({ op, path: 'clients', value: { a: 1 } }, cli.token)).status, 400);
    }
    // cliente lê o próprio doc inexistente → null
    assert.equal((await ok({ op: 'get', path: 'clients/' + cli2.uid }, cli2.token)).value, null);
    // del: admin ou o próprio
    await ok({ op: 'set', path: 'clients/' + cli2.uid, value: { a: 1 } }, cli2.token);
    await ok({ op: 'del', path: 'clients/' + cli2.uid }, cli2.token);
    assert.equal(deps.store.docs.has('clients/' + cli2.uid), false);
    await ok({ op: 'del', path: p }, adm.token);
    assert.equal(deps.store.docs.has(p), false);
  });

  test('clients: log saneado (XSS em "Atividade ao vivo" e e-mail falso)', async () => {
    const { ok, adm, cli } = await setup();
    const p = 'clients/' + cli.uid;
    const evil = '1"><img src=x onerror=alert(1)>';
    const good = { k: 'Arroz', old: 5, nw: 6.5, f: 'Forn', d: '2026-01-02', t: 1700000000000, w: 'main', wn: 'Cardápio' };
    const log = [good, { ...good, nw: evil, old: '7', t: 'x', e: 'admin@falso.com', extra: { a: 1 }, k: { o: 1 } }, 'lixo', null];
    await ok({ op: 'set', path: p, value: { prices: {}, log, t: 1 } }, cli.token);
    const v = (await ok({ op: 'get', path: p }, adm.token)).value;
    assert.deepEqual(v.log[0], good);
    assert.deepEqual(v.log[1], { k: '', f: 'Forn', d: '2026-01-02', w: 'main', wn: 'Cardápio', old: 7, nw: 0, t: 0 });
    assert.equal(v.log.length, 2);
    // update com log também é saneado; no máximo 80 itens (os últimos)
    await ok({ op: 'update', path: p, value: { log: Array.from({ length: 100 }, (_, i) => ({ ...good, t: i })) } }, cli.token);
    const v2 = (await ok({ op: 'get', path: p }, adm.token)).value;
    assert.equal(v2.log.length, 80);
    assert.equal(v2.log[0].t, 20);
  });

  test('clients: só {email, prices, log, t}; prices saneado; "__proto__" descartado; teto de 256 KB', async () => {
    const { call, ok, adm, cli } = await setup();
    const p = 'clients/' + cli.uid;
    const good = { k: 'Arroz', old: 5, nw: 6.5, f: '', d: '', t: 1, w: 'main', wn: 'C' };
    const prices = JSON.parse('{"Arroz":{"p":"5.5","t":2},"__proto__":{"p":1},"Feijão":3,"Sal":{"p":"<b>","x":1}}');
    const log = JSON.parse(JSON.stringify([good])).concat(JSON.parse('[{"k":"__proto__","nw":9,"w":"main"}]'));
    await ok({ op: 'set', path: p, value: { email: 'x@y.com', prices, log, t: '3', lixo: 'x'.repeat(1000), outro: { a: 1 } } }, cli.token);
    const v = (await ok({ op: 'get', path: p }, adm.token)).value;
    assert.deepEqual(Object.keys(v).sort(), ['email', 'log', 'prices', 't']);
    assert.deepEqual(v.prices, { Arroz: { p: 5.5, t: 2 }, Sal: { p: 0, t: 0 } });
    assert.equal(Object.getPrototypeOf(v.prices), Object.prototype);
    assert.deepEqual(v.log, [good]);
    assert.equal(v.t, 3);
    // doc grande demais (cabe nos 2 MB gerais, não nos 256 KB de clients)
    const many = {};
    for (let i = 0; i < 1500; i++) many['insumo-' + i + '-' + 'x'.repeat(150)] = { p: 1, t: 1 };
    const r = await call({ op: 'set', path: p, value: { prices: many } }, cli.token);
    assert.equal(r.status, 413);
    assert.equal(r.body.code, 'too-large');
  });

  test('shared: cliente não vê os e-mails dos outros destinatários', async () => {
    const { ok, adm, cli } = await setup();
    await ok({ op: 'set', path: 'shared/w1', value: { name: 'P', to: ['outro@x.com', 'Cliente@Mail.com', 'todos'], data: '{}', t: 1 } }, adm.token);
    assert.deepEqual((await ok({ op: 'get', path: 'shared/w1' }, cli.token)).value.to, ['cliente@mail.com', 'todos']);
    assert.deepEqual((await ok({ op: 'get', path: 'shared' }, cli.token)).value.w1.to, ['cliente@mail.com', 'todos']);
    assert.deepEqual((await ok({ op: 'get', path: 'shared/w1' }, adm.token)).value.to, ['outro@x.com', 'Cliente@Mail.com', 'todos']);
  });

  test('users: cada usuário vê e grava só os seus; admin vê e edita todos', async () => {
    const { call, ok, adm, cli, cli2 } = await setup();
    const ws = (name, extra = {}) => JSON.stringify({ id: 'abc1234', name, cmv: 30, ing: { Sal: { u: 'kg', p: 2 } }, dishes: [{ id: 'd1', c: 'Entradas', n: 'Pão', y: '1', nt: '', s: 10, i: [['Sal', 5]] }], cats: ['Entradas'], ...extra });
    const k1 = `users/${cli.uid}_abc1234`;
    const k2 = `users/${cli2.uid}_zzz9999`;
    await ok({ op: 'set', path: k1, value: { data: ws('Do cliente 1'), cid: 'c', by: 'x', t: 5 } }, cli.token);
    await ok({ op: 'set', path: k2, value: { data: ws('Do cliente 2'), t: 6 } }, cli2.token);
    // cada um vê só o seu
    const l1 = (await ok({ op: 'get', path: 'users' }, cli.token)).value;
    assert.deepEqual(Object.keys(l1), [`${cli.uid}_abc1234`]);
    assert.equal(l1[`${cli.uid}_abc1234`].email, 'cliente@mail.com');
    assert.equal(l1[`${cli.uid}_abc1234`].name, 'Do cliente 1');
    assert.equal((await call({ op: 'get', path: k2 }, cli.token)).status, 403);
    assert.equal((await call({ op: 'set', path: k2, value: { data: ws('x') } }, cli.token)).status, 403);
    assert.equal((await call({ op: 'del', path: k2 }, cli.token)).status, 403);
    // id sem o formato <uid>_<ws> → 400
    assert.equal((await call({ op: 'set', path: `users/${cli.uid}`, value: { data: ws('x') } }, cli.token)).status, 400);
    // admin vê todos e edita mantendo o e-mail do dono
    const la = (await ok({ op: 'get', path: 'users' }, adm.token)).value;
    assert.equal(Object.keys(la).length, 2);
    await ok({ op: 'set', path: k1, value: { data: ws('Editado pelo admin'), t: 9 } }, adm.token);
    const d1 = (await ok({ op: 'get', path: k1 }, cli.token)).value;
    assert.equal(d1.email, 'cliente@mail.com');
    assert.equal(d1.name, 'Editado pelo admin');
    // os cardápios não aparecem na coleção de atividade
    await ok({ op: 'set', path: `clients/${cli.uid}`, value: { prices: {}, log: [], t: 1 } }, cli.token);
    assert.deepEqual(Object.keys((await ok({ op: 'get', path: 'clients' }, adm.token)).value), [cli.uid]);
    // lápide e del
    await ok({ op: 'set', path: k2, value: { del: true, t: 10, data: 'ignorado' } }, cli2.token);
    const tomb = (await ok({ op: 'get', path: k2 }, adm.token)).value;
    assert.equal(tomb.del, true);
    assert.equal(tomb.data, undefined);
    await ok({ op: 'del', path: k1 }, adm.token);
    assert.equal((await ok({ op: 'get', path: k1 }, cli.token)).value, null);
    assert.equal((await call({ op: 'update', path: k1, value: { data: ws('x') } }, cli.token)).status, 400);
  });

  test('users: cardápio saneado (ids e números seguros para o HTML do admin)', async () => {
    const { ok, adm, cli } = await setup();
    const evil = {
      id: '"><img src=x onerror=alert(1)>', name: '<b>Meu</b>', cmv: 'x', pp: '"><script>', extra: 1,
      ing: { __proto__: null, Sal: { u: '"><x>', p: '1"><x>', src: 'a"b' }, ['"><i>']: { u: 'kg', p: 3 } },
      dishes: [{ id: '"><svg onload=1>', c: 'C', n: 'N', y: 'Y', nt: 'T', s: '"><x>', yg: 'z', pq: '1e3', i: [['Sal', '"><x>'], 'lixo'], z: 1 }, 'lixo'],
      cats: ['C', { a: 1 }], m: { l: { f: '"><x>', h: 65, zz: 1 }, q: { f: 1 } },
    };
    const k = `users/${cli.uid}_abc1234`;
    await ok({ op: 'set', path: k, value: { data: JSON.stringify(evil) } }, cli.token);
    const w = JSON.parse((await ok({ op: 'get', path: k }, adm.token)).value.data);
    assert.match(w.id, /^[A-Za-z0-9_-]+$/);
    assert.equal(w.name, '<b>Meu</b>'); // texto: o frontend escapa
    assert.equal(w.cmv, 26);
    assert.equal(w.pp, 0);
    assert.equal(w.extra, undefined);
    assert.deepEqual(w.ing.Sal, { u: 'kg', p: 0 });
    assert.deepEqual(w.ing['"><i>'], { u: 'kg', p: 3 });
    assert.equal(w.dishes.length, 1);
    assert.match(w.dishes[0].id, /^[A-Za-z0-9_-]+$/);
    assert.equal(w.dishes[0].s, 0);
    assert.equal(w.dishes[0].yg, 0);
    assert.equal(w.dishes[0].pq, 1000);
    assert.deepEqual(w.dishes[0].i, [['Sal', 0]]);
    assert.equal(w.dishes[0].z, undefined);
    assert.deepEqual(w.cats, ['C']);
    assert.deepEqual(w.m, { l: { f: 0, h: 65 } });
  });

  test('set substitui; update faz merge raso e cria', async () => {
    const { ok, adm } = await setup();
    await ok({ op: 'update', path: 'master/novo', value: { a: 1, n: { x: 1, y: 2 } } }, adm.token);
    await ok({ op: 'update', path: 'master/novo', value: { b: 2, n: { z: 3 } } }, adm.token);
    assert.deepEqual((await ok({ op: 'get', path: 'master/novo' }, adm.token)).value, { a: 1, b: 2, n: { z: 3 } });
    await ok({ op: 'set', path: 'master/novo', value: { c: 3 } }, adm.token);
    assert.deepEqual((await ok({ op: 'get', path: 'master/novo' }, adm.token)).value, { c: 3 });
  });

  test('segundo admin (lista do env, maiúsculas/espaços) também é admin', async () => {
    const { ok } = await setup();
    const a2 = await ok({ op: 'login', email: 'OUTRO.ADM@jh.com', password: 'admin456' });
    assert.equal((await ok({ op: 'me' }, a2.token)).admin, true);
    await ok({ op: 'get', path: 'master' }, a2.token);
  });
});

describe('nota', () => {
  const img = { media_type: 'image/jpeg', data: Buffer.from('fake-jpeg').toString('base64') };

  test('sem chave → 503 unavailable (createNota real sem apiKey)', async () => {
    const { call, cli } = await setup({ nota: createNota({ apiKey: undefined }) });
    const r = await call({ op: 'nota', prompt: 'leia', images: [img] }, cli.token);
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'unavailable');
  });

  test('nota nula → 503', async () => {
    const s = await setup({ nota: null });
    const r = await s.call({ op: 'nota', prompt: 'leia', images: [] }, s.cli.token);
    assert.equal(r.status, 503);
  });

  test('ok: devolve {json} e repassa imagens', async () => {
    const fake = createFakeNota({ text: '```json\n{"fornecedor":"Atacadão","itens":[{"descricao":"Arroz","quantidade":1}]}\n```' });
    const { ok, cli } = await setup({ nota: fake });
    const r = await ok({ op: 'nota', prompt: 'leia a nota', images: [img] }, cli.token);
    assert.deepEqual(r, { json: { fornecedor: 'Atacadão', itens: [{ descricao: 'Arroz', quantidade: 1 }] } });
    assert.deepEqual(fake.calls[0], { prompt: 'leia a nota', images: [img] });
  });

  test('validação de entrada', async () => {
    const { call, cli } = await setup({ nota: createFakeNota() });
    const bad = [
      { prompt: '' },
      { prompt: 5 },
      { prompt: 'x'.repeat(60001) },
      { prompt: 'x', images: 'a' },
      { prompt: 'x', images: [img, img, img, img, img] },
      { prompt: 'x', images: [{ media_type: 'application/pdf', data: 'AAAA' }] },
      { prompt: 'x', images: [{ media_type: 'image/png', data: '' }] },
      { prompt: 'x', images: [{ media_type: 'image/png', data: 'não é base64!' }] },
      { prompt: 'x', images: [null] },
    ];
    for (const b of bad) {
      const r = await call({ op: 'nota', ...b }, cli.token);
      assert.equal(r.status, 400, JSON.stringify(b).slice(0, 80));
    }
    const big = await call({ op: 'nota', prompt: 'x', images: [{ media_type: 'image/png', data: 'A'.repeat(5 * 1024 * 1024 + 4) }] }, cli.token);
    assert.equal(big.status, 413);
    const ok4 = await call({ op: 'nota', prompt: 'x'.repeat(60000), images: [img, img, img, img] }, cli.token);
    assert.equal(ok4.status, 200);
  });

  test('saída ruim da IA → 502 bad_ai_output', async () => {
    const { call, cli } = await setup({ nota: createFakeNota({ text: 'desculpe, não consegui' }) });
    const r = await call({ op: 'nota', prompt: 'x', images: [img] }, cli.token);
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'bad_ai_output');
  });
});

import { parseAdmins as _pa } from '../lib/handler.js';
import { test as _t } from 'node:test';
import _assert from 'node:assert/strict';
_t('parseAdmins tolera ; espaços, quebras de linha, aspas e maiúsculas', () => {
  _assert.deepEqual(_pa(' "Luiscastellar.lc@outlook.com"; jorginhocenchef@gmail.com\n x@y.com ,'),
    ['luiscastellar.lc@outlook.com', 'jorginhocenchef@gmail.com', 'x@y.com']);
});
