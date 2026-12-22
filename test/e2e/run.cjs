// Teste ponta a ponta com o frontend real (public/index.html) + lib/handler.js em memória.
// Usa o Playwright instalado globalmente (NÃO é dependência do projeto).
//
//   node test/e2e/run.cjs              (HEADED=1 para ver o navegador; E2E_SLOWMO=200 para desacelerar)
//
// Roteiro: admin entra → edita preço de um insumo → compartilha o cardápio com o cliente →
// cliente se cadastra e vê o cardápio (com o preço novo) → cliente lança nota manual →
// admin vê o lançamento em "Atividade ao vivo". Extras: sessão restaurada após recarregar,
// item de log malicioso não executa script no painel do admin, nenhuma chamada /api/jh inesperada ≥ 400.
'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const CLIENT = { email: 'cliente.e2e@exemplo.com', password: 'cliente123' };
const NEW_PRICE = '12.34';
const NOTA_PRICE = '15.5';
const T = 20000;

const step = (s) => console.log('▶', s);

async function skipIntroAndLogin(page, url, { email, password }, register) {
  await page.goto(url);
  await page.click('#intro .skip');
  await page.waitForSelector('#login.on', { timeout: T });
  await page.fill('#em', email);
  await page.fill('#pw', password);
  await page.click(register ? '#login button.btn.alt' : '#login button.btn:not(.alt)');
  await page.waitForSelector('#app.on', { timeout: T });
}

function watchApi(page, who, bad) {
  page.on('response', async (r) => {
    if (!r.url().endsWith('/api/jh')) return;
    if (r.status() >= 400) {
      let body = '';
      try { body = await r.text(); } catch {}
      const req = r.request().postData() || '';
      bad.push(`${who}: ${r.status()} ${req.slice(0, 120)} → ${body.slice(0, 200)}`);
    }
  });
  page.on('pageerror', (e) => bad.push(`${who}: pageerror ${e.message}`));
}

(async () => {
  const { startServer, ADMIN } = await import(pathToFileURL(path.join(__dirname, 'server.js')).href);
  const srv = await startServer({ port: Number(process.env.PORT) || 0 });
  console.log('servidor', srv.url);
  const browser = await chromium.launch({ headless: !process.env.HEADED, slowMo: Number(process.env.E2E_SLOWMO) || 0 });
  const bad = [];
  let ok = false;
  try {
    // ── 1. admin entra ──
    step('admin faz login');
    const actx = await browser.newContext();
    const admin = await actx.newPage();
    watchApi(admin, 'admin', bad);
    await skipIntroAndLogin(admin, srv.url, ADMIN, false);
    await admin.waitForFunction(() => /Administrador/.test(document.querySelector('#who').textContent) && /sincronizados/.test(document.querySelector('#who').textContent), null, { timeout: T });
    await waitFor(async () => (await srv.deps.store.getDoc('master', 'main')) != null, 'master/main gravado');

    // ── 2. edita preço ──
    step('admin edita preço de insumo');
    await admin.click('.tab[data-v="v2"]');
    const inp = admin.locator('#it input[data-p]').first();
    const insumo = await inp.getAttribute('data-p');
    await inp.fill(NEW_PRICE);
    await inp.blur();
    await waitFor(async () => {
      const d = await srv.deps.store.getDoc('master', 'main');
      return d && JSON.parse(d.data).ing[insumo].p === Number(NEW_PRICE);
    }, `master/main com ${insumo} = ${NEW_PRICE}`);
    const mainSize = Buffer.byteLength(JSON.stringify(await srv.deps.store.getDoc('master', 'main')));
    console.log(`  insumo: ${insumo}; master/main = ${(mainSize / 1024).toFixed(0)} KB (limite 2 MB)`);

    // ── 3. compartilha com o cliente ──
    step('admin compartilha com o cliente');
    await admin.click('#bsh');
    await admin.waitForSelector('.md [data-e="main"]', { timeout: T });
    await admin.fill('.md [data-e="main"]', CLIENT.email);
    await admin.click('.md button[data-a="main"]');
    await admin.waitForFunction((e) => [...document.querySelectorAll('.md .ch')].some((x) => x.textContent.includes(e)), CLIENT.email, { timeout: T });
    await admin.click('.md #mx');
    const sh = await srv.deps.store.getDoc('shared', 'main');
    assert.equal(sh.owner, ADMIN.email);
    assert.deepEqual(sh.to, [CLIENT.email]);
    assert.equal(JSON.parse(sh.data).ing[insumo].p, Number(NEW_PRICE));

    // ── 4. cliente se cadastra e vê o cardápio ──
    step('cliente se cadastra e vê o cardápio');
    const cctx = await browser.newContext();
    const cli = await cctx.newPage();
    watchApi(cli, 'cliente', bad);
    await skipIntroAndLogin(cli, srv.url, CLIENT, true);
    await cli.waitForFunction(() => /Usuário/.test(document.querySelector('#who').textContent) && /tempo real/.test(document.querySelector('#who').textContent), null, { timeout: T });
    // o usuário começa no próprio cardápio; o compartilhado aparece no seletor com 🔒 (só leitura)
    await cli.waitForFunction(() => [...document.querySelectorAll('#ws option')].some((o) => o.textContent.startsWith('🔒')), null, { timeout: T });
    assert.ok((await cli.$$eval('#ws option', (o) => o.map((x) => x.textContent))).some((t) => t.includes('Meu cardápio')), 'usuário tem o próprio cardápio');
    await cli.selectOption('#ws', await cli.$eval('#ws', (e) => [...e.options].find((o) => o.textContent.startsWith('🔒')).value));
    assert.ok(await cli.evaluate(() => document.body.classList.contains('ro')), 'cardápio compartilhado é só leitura');
    const nDishes = Number(await cli.textContent('#b1'));
    assert.ok(nDishes > 0, 'cliente deveria ver pratos do cardápio compartilhado');
    await cli.click('.tab[data-v="v2"]');
    const cliPrice = await cli.locator(`#it input[data-p="${insumo}"]`).inputValue();
    assert.equal(Number(cliPrice), Number(NEW_PRICE), 'cliente vê o preço editado pelo admin');
    console.log(`  cliente vê ${nDishes} pratos; ${insumo} = ${cliPrice}`);

    // ── 4b. sessão restaurada (op "me") ao recarregar ──
    step('cliente recarrega a página e continua logado');
    await cli.reload();
    await cli.click('#intro .skip');
    await cli.waitForSelector('#app.on', { timeout: T });
    await cli.waitForFunction(() => /tempo real/.test(document.querySelector('#who').textContent), null, { timeout: T });

    // ── 5. cliente lança nota manual ──
    step('cliente lança nota manual');
    let alertMsg = null;
    cli.on('dialog', (d) => { alertMsg = d.message(); d.accept(); });
    await cli.click('.tab[data-v="v6"]');
    await cli.click('#v6 [data-act="nota"]');
    await cli.waitForSelector('.md #na', { timeout: T });
    await cli.click('.md #na');
    await cli.selectOption('.md select[data-ns="0"]', insumo);
    await cli.fill('.md input[data-np="0"]', NOTA_PRICE);
    await cli.click('.md #no');
    await waitFor(async () => alertMsg !== null, 'alerta de conclusão');
    console.log('  alerta:', alertMsg);
    assert.match(alertMsg, /1 preço\(s\) atualizado\(s\)\.$/, 'envio ao servidor sem erro');
    const me = JSON.parse(await cli.evaluate(() => localStorage.getItem('jh_sv')));
    const cdoc = await srv.deps.store.getDoc('clients', me.uid);
    assert.equal(cdoc.email, CLIENT.email);
    assert.equal(cdoc.log.at(-1).k, insumo);
    assert.equal(cdoc.log.at(-1).nw, Number(NOTA_PRICE));

    // ── 6. admin vê em Atividade ao vivo ──
    step('admin vê o lançamento em Atividade ao vivo');
    await admin.click('#ta');
    await admin.waitForFunction(
      ({ k, e }) => { const t = document.querySelector('#act').textContent; return t.includes(k) && t.includes(e) && /15,50/.test(t); },
      { k: insumo, e: CLIENT.email }, { timeout: T });
    console.log('  atividade:', (await admin.textContent('#act .ac')).replace(/\s+/g, ' ').trim());

    // ── 7. log malicioso não vira script no painel do admin ──
    step('log malicioso do cliente é neutralizado pelo servidor');
    await admin.evaluate(() => { window.__xss = 0; });
    const evil = await cli.evaluate(async ({ k }) => {
      const sv = JSON.parse(localStorage.getItem('jh_sv'));
      const r = await fetch('/api/jh', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sv.tok },
        body: JSON.stringify({ op: 'update', path: 'clients/' + sv.uid, value: { log: [{ k, old: 1, nw: '1"><img src=x onerror="window.__xss=1">', t: Date.now() + 5000, w: 'main', wn: 'X', e: 'admin@falso' }] } }) });
      return r.status;
    }, { k: insumo });
    assert.equal(evil, 200);
    await admin.waitForFunction(() => document.querySelectorAll('#act .ac').length === 1 && /R\$\s*0,00/.test(document.querySelector('#act .ac').textContent), null, { timeout: T });
    await admin.waitForTimeout(500);
    assert.equal(await admin.evaluate(() => window.__xss), 0, 'script injetado executou');
    assert.equal(await admin.locator('#act img').count(), 0, 'img injetada no DOM');
    assert.ok(!(await admin.textContent('#act')).includes('admin@falso'), 'e-mail falsificado exibido');

    assert.deepEqual(bad, [], 'chamadas /api/jh com erro ou exceções na página');
    ok = true;
  } finally {
    await browser.close();
    await srv.close();
    if (bad.length) console.log('problemas:\n  ' + bad.join('\n  '));
    console.log(ok ? '\nE2E OK' : '\nE2E FALHOU');
    process.exitCode = ok ? 0 : 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });

async function waitFor(fn, what, ms = T) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('tempo esgotado: ' + what);
}
