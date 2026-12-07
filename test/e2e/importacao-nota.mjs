// Teste da importação de nota fiscal por XML (NF-e) e por PDF (com texto e escaneado), no frontend real.
// Rodar:  NODE_PATH="$(npm root -g)" PDFJS_DIR=/caminho/node_modules/pdfjs-dist/build node test/e2e/importacao-nota.mjs
// PDFJS_DIR: pasta com pdf.min.js e pdf.worker.min.js da versão 3.11.174 (npm i pdfjs-dist@3.11.174), usada
// no lugar do cdnjs quando a rede do teste não o alcança. Sem PDFJS_DIR, usa o cdnjs.
import { startServer, ADMIN } from './server.js';
import { createFakeNota } from '../fakes.js';
import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module'; import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-nota-')) + '/';
const FX = new URL('./fixtures/', import.meta.url).pathname;
const assert = (c, m) => { if (!c) { console.error('FALHOU: ' + m); process.exit(1); } };
const nota = createFakeNota({ fn: (a) => ({ fornecedor: 'Hortifruti Rio', data: '2026-12-06', itens: [{ descricao: 'TOMATE ITALIANO', quantidade: 10, unidade: 'kg', valor_unitario: 8.5, valor_total: 85, insumo: 'Tomate italiano' }] }) });
const s = await startServer({ port: 0, nota });
const b = await chromium.launch(); const ctx = await b.newContext();
if (process.env.PDFJS_DIR) await ctx.route(/cdnjs\.cloudflare\.com\/.*\/(pdf(\.worker)?\.min\.js)$/, (r, req) => r.fulfill({ path: path.join(process.env.PDFJS_DIR, req.url().split('/').pop()), contentType: 'application/javascript' }));
// PDFs de teste
const mk = await ctx.newPage();
await mk.setContent('<h3>DANFE</h3><p>HORTIFRUTI RIO LTDA</p><table><tr><td>TOMATE ITALIANO</td><td>KG</td><td>10,000</td><td>8,50</td><td>85,00</td></tr></table>'); await mk.pdf({ path: D + 'texto.pdf' });
const png = await mk.screenshot({ type: 'png' });
await mk.setContent(`<img src="data:image/png;base64,${png.toString('base64')}">`); await mk.pdf({ path: D + 'escaneado.pdf' }); await mk.close();
const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => { console.log('dialog:', d.message()); d.accept(); });
await p.goto(s.url); await p.click('.skip'); await p.fill('#em', ADMIN.email); await p.fill('#pw', ADMIN.password); await p.click('button.btn:not(.alt)'); await p.waitForSelector('#app.on'); await p.waitForTimeout(1500);
const rows = () => p.$$eval('.md #nr tr', trs => trs.slice(1).map(tr => [tr.cells[0].textContent, tr.querySelector('select').value, tr.querySelector('input').value].join(' | ')));
// XML
await p.click('[data-act=nota]'); await p.setInputFiles('#nfx', FX + 'nfe-exemplo.xml'); await p.waitForTimeout(500);
console.log('XML status:', await p.textContent('#ns')); console.log((await rows()).join('\n'));
await p.click('.md #no'); await p.waitForTimeout(500);
const pr = await p.evaluate(() => ({ mus: W.ing['Mussarela'].p, parm: W.ing['Parmesão'].p, azeite: W.ing['Azeite'].p }));
assert(pr.mus === 58.9 && pr.parm === 95 && pr.azeite === 43, 'preços do XML'); console.log('preços após aplicar:', await p.evaluate(() => ({ mus: W.ing['Mussarela'].p, parm: W.ing['Parmesão'].p, azeite: W.ing['Azeite'].p })));
// PDF com texto
await p.click('[data-act=nota]'); await p.setInputFiles('#nfp', D + 'texto.pdf'); await p.waitForFunction(() => /itens lidos|Não/.test(document.querySelector('#ns').textContent), null, { timeout: 20000 });
console.log('PDF texto:', await p.textContent('#ns'), '|', (await rows()).join(';'));
const c1 = nota.calls.at(-1); assert(c1.prompt.includes('TOMATE ITALIANO') && c1.images.length === 0, 'PDF com texto'); console.log('  prompt tem texto?', c1.prompt.includes('TEXTO DA NOTA') && c1.prompt.includes('TOMATE ITALIANO'), 'imagens:', c1.images.length);
await p.click('.md #nx');
// PDF escaneado
await p.click('[data-act=nota]'); await p.setInputFiles('#nfp', D + 'escaneado.pdf'); await p.waitForFunction(() => /itens lidos|Não/.test(document.querySelector('#ns').textContent), null, { timeout: 30000 });
const c2 = nota.calls.at(-1); console.log('PDF escaneado:', await p.textContent('#ns'), '| imagens enviadas:', c2.images.length, c2.images[0]?.media_type, Math.round((c2.images[0]?.data.length||0)/1024)+'KB');
assert(c2.images.length >= 1, 'PDF escaneado vira imagem'); assert(!errs.length, 'erros de página: ' + errs);
console.log('IMPORTACAO NOTA OK');
await b.close(); process.exit(0);
