// Cada usuário tem o próprio cardápio (editável); admins veem e editam os de todos.
// Rodar:  NODE_PATH="$(npm root -g)" node test/e2e/usuarios.mjs
import { startServer, ADMIN } from './server.js';
import { createFakeNota } from '../fakes.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const assert = (c, m) => { if (!c) { console.error('FALHOU: ' + m); process.exit(1); } };
const s = await startServer({ port: 0, nota: createFakeNota({ enabled: false }) });
const b = await chromium.launch();
const errs = [];
async function open(email, password, reg) {
  const ctx = await b.newContext(); const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(email + ': ' + e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto(s.url); await p.click('.skip'); await p.fill('#em', email); await p.fill('#pw', password);
  await p.click(reg ? 'button.btn.alt' : 'button.btn:not(.alt)'); await p.waitForSelector('#app.on'); await p.waitForTimeout(1800);
  return p;
}
const opts = (p) => p.$$eval('#ws option', (o) => o.map((x) => x.textContent));
const dishes = (p) => p.$$eval('#list .dn', (o) => o.map((x) => x.textContent));
const addDish = async (p, n) => {
  await p.click('[data-act=nd]'); await p.fill('#mf0', n); await p.fill('#mf1', 'Pratos'); await p.click('#mo'); await p.waitForTimeout(1500);
};

// usuário A cria um prato no próprio cardápio
const a = await open('ana@cli.test', 'abcdef', true);
assert((await opts(a)).some((t) => t.includes('Meu cardápio')), 'usuário A ganhou "Meu cardápio": ' + (await opts(a)));
assert(!(await a.evaluate(() => document.body.classList.contains('ro'))), 'cardápio do usuário A é editável');
await addDish(a, 'Prato da Ana');
assert((await dishes(a)).includes('Prato da Ana'), 'prato criado pelo usuário A');
const docsA = Object.entries((await s.deps.store.listDocs('clients'))).filter(([k]) => k.includes('_'));
assert(docsA.length === 1 && JSON.parse(docsA[0][1].data).dishes.some((d) => d.n === 'Prato da Ana'), 'cardápio do A gravado no servidor');

// usuário B não vê o cardápio do A
const bb = await open('bia@cli.test', 'abcdef', true);
assert(!(await opts(bb)).some((t) => t.includes('ana')), 'B não vê o cardápio de A: ' + (await opts(bb)));
assert(!(await dishes(bb)).includes('Prato da Ana'), 'B não vê o prato de A');
await addDish(bb, 'Prato da Bia');

// admin vê os dois e edita o do A
const ad = await open(ADMIN.email, ADMIN.password, false);
const oa = await opts(ad);
console.log('seletor do admin:', oa.join(' | '));
assert(oa.some((t) => t.includes('ana@cli.test')) && oa.some((t) => t.includes('bia@cli.test')), 'admin vê os cardápios dos dois usuários');
const va = await ad.$eval('#ws', (e) => [...e.options].find((o) => o.textContent.includes('ana@cli.test')).value);
await ad.selectOption('#ws', va); await ad.waitForTimeout(500);
assert((await dishes(ad)).includes('Prato da Ana'), 'admin abre o cardápio do A');
await addDish(ad, 'Sugestão do chef');
await a.waitForTimeout(3500);
assert((await dishes(a)).includes('Sugestão do chef'), 'usuário A recebe a edição do admin');
const mainDoc = await s.deps.store.getDoc('master', 'main');
assert(!mainDoc || !JSON.parse(mainDoc.data).dishes.some((d) => d.n === 'Sugestão do chef'), 'edição no cardápio do A não vai para o mestre');
const docA = Object.entries(await s.deps.store.listDocs('clients')).find(([k, d]) => k.includes('_') && d.email === 'ana@cli.test')[1];
assert(docA.email === 'ana@cli.test', 'e-mail do dono mantido');
// o B continua sem ver
await bb.waitForTimeout(1500);
assert(!(await dishes(bb)).includes('Sugestão do chef'), 'B não recebe a edição do cardápio do A');
assert(!errs.length, 'erros de página: ' + errs.join('; '));
console.log('USUARIOS OK');
await b.close(); await s.close();
