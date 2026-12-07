import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler } from '../lib/handler.js';
import { toNodeHandler } from '../lib/http.js';
import { configScript } from '../api/config.js';
import configHandler from '../api/config.js';
import { createFakeDeps } from './fakes.js';
import { readFileSync, existsSync } from 'node:fs';

test('config.js gera window.JH_CFG a partir do env', () => {
  const s = configScript({ ADMIN_EMAILS: ' A@x.com, b@Y.com ,', POLL_MS: '3000' });
  assert.equal(s, 'window.JH_CFG={"api":"/api/jh","admins":["a@x.com","b@y.com"],"poll":3000};\n');
  const ctx = {};
  new Function('window', s)(ctx);
  assert.deepEqual(ctx.JH_CFG, { api: '/api/jh', admins: ['a@x.com', 'b@y.com'], poll: 3000 });
  assert.match(configScript({}), /"admins":\[\],"poll":5000/);
  assert.match(configScript({ POLL_MS: 'abc' }), /"poll":5000/);
});

test('api/config responde JavaScript sem cache', async () => {
  const h = {};
  let out = '';
  const res = { setHeader: (k, v) => { h[k.toLowerCase()] = v; }, end: (b) => { out = b; } };
  await configHandler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.match(h['content-type'], /^application\/javascript/);
  assert.equal(h['cache-control'], 'no-store');
  assert.match(out, /^window\.JH_CFG=/);
});

test('vercel.json e ausência de public/config.js', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(v.outputDirectory, 'public');
  assert.deepEqual(v.rewrites, [{ source: '/config.js', destination: '/api/config' }]);
  assert.equal(v.functions['api/jh.js'].maxDuration, 60);
  assert.ok(!existsSync(new URL('../public/config.js', import.meta.url)), 'public/config.js anularia o rewrite');
});

test('adaptador Node: servidor http real e corpo pré-parseado (Vercel)', async () => {
  const deps = createFakeDeps({ env: { ADMIN_EMAILS: 'adm@x.com' } });
  const node = toNodeHandler(() => createHandler(deps));
  const srv = http.createServer(node);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/api/jh`;
  try {
    const post = (body, tok, raw) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
        body: raw ?? JSON.stringify(body),
      });
    let r = await post({ op: 'register', email: 'c@x.com', password: 'abcdef' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const { token } = await r.json();
    r = await post({ op: 'me' }, token);
    assert.equal((await r.json()).email, 'c@x.com');
    r = await post({ op: 'me' });
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), { error: 'Faça login novamente.', code: 'unauthenticated' });
    r = await post(null, null, '{ruim');
    assert.equal(r.status, 400);
  } finally {
    srv.close();
  }

  // Estilo Vercel: req.body já é objeto
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.out = b; } };
  await node({ method: 'POST', headers: {}, body: { op: 'ver' } }, res);
  assert.equal(res.statusCode, 401);
  const res2 = { setHeader() {}, end(b) { this.out = b; } };
  const orig = console.error;
  console.error = () => {};
  try {
    await toNodeHandler(() => { throw new Error('sem env'); })({ method: 'POST', headers: {}, body: {} }, res2);
  } finally {
    console.error = orig;
  }
  assert.equal(res2.statusCode, 500);
  assert.equal(JSON.parse(res2.out).code, 'misconfigured');
});
