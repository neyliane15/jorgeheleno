// Leitura LOCAL (sem IA) do PDF da nota: DANFE de NF-e (com descrição quebrada em linhas) e cupom NFC-e.
// Rodar:  NODE_PATH="$(npm root -g)" PDFJS_DIR=/caminho/pdfjs-dist/build node test/e2e/importacao-pdf-local.mjs
import { startServer, ADMIN } from './server.js';
import { createFakeNota } from '../fakes.js';
import os from 'node:os'; import path from 'node:path'; import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-pdf-')) + '/';
const assert = (c, m) => { if (!c) { console.error('FALHOU: ' + m); process.exit(1); } };
const got = {};
const s = await startServer({ port: 0, nota: createFakeNota({ enabled: false }) });
const b = await chromium.launch(); const ctx = await b.newContext();
if (process.env.PDFJS_DIR) await ctx.route(/cdnjs\.cloudflare\.com\/.*\/(pdf(\.worker)?\.min\.js)$/, (r, req) => r.fulfill({ path: path.join(process.env.PDFJS_DIR, req.url().split('/').pop()), contentType: 'application/javascript' }));
const mk = await ctx.newPage();
const td = a => '<tr>' + a.map(x => `<td>${x}</td>`).join('') + '</tr>';
await mk.setContent(`<style>body{font:9px Arial}td{border:1px solid #000;padding:2px;vertical-align:top}</style>
<div>RECEBEMOS DE LATICINIOS SERRA LTDA OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL INDICADA AO LADO</div>
<div>IDENTIFICAÇÃO DO EMITENTE</div><div>LATICINIOS SERRA LTDA</div><div>DANFE Nº 000.123.456</div>
<div>DATA DA EMISSÃO 05/12/2026</div><br>
<table>${td(['CÓDIGO','DESCRIÇÃO DO PRODUTO / SERVIÇO','NCM/SH','O/CST','CFOP','UN','QUANT','VALOR UNIT','VALOR TOTAL','B.CÁLC ICMS','VALOR ICMS','ALÍQ'])}
${td(['1001','QUEIJO MUSSARELA FATIADA','04061010','0102','5102','KG','5,0000','58,9000','294,50','0,00','0,00','0,00'])}
${td(['1002','QJ PARMESAO RALADO 1KG','04069090','000','5102','UN','2,0000','95,0000','190,00','190,00','22,80','12,00'])}
${td(['1003','AZEITE EXTRA VIRGEM 500ML','15091000','060','5405','UN','6,0000','21,5000','129,00','0,00','0,00','0,00'])}
${td(['1004','TOMATE ITALIANO','07020000','0102','5102','KG','1.200,0000','8,5000','10.200,00','0,00','0,00','0,00'])}</table>
<div>VALOR TOTAL DA NOTA 10.813,50</div>`); await mk.pdf({ path: D + 'danfe.pdf' });
await mk.setContent(`<style>body{font:10px monospace}</style><pre>MERCADO BOM PRECO LTDA
CNPJ 00.000.000/0001-00
Documento Auxiliar da Nota Fiscal de Consumidor Eletronica
001 7891000100103 MANTEIGA COM SAL 200G 2 UN X 12,90 25,80
002 2000000000011 BANANA PRATA 1,350 KG X 6,99 9,44
QTD. TOTAL DE ITENS 2
Emissão: 06/12/2026 14:22:10</pre>`); await mk.pdf({ path: D + 'nfce.pdf' }); await mk.close();
const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto(s.url); await p.click('.skip'); await p.fill('#em', ADMIN.email); await p.fill('#pw', ADMIN.password); await p.click('button.btn:not(.alt)'); await p.waitForSelector('#app.on'); await p.waitForTimeout(1500);
const rows = () => p.$$eval('.md #nr tr', trs => trs.slice(1).map(tr => [tr.cells[0].textContent, tr.querySelector('select').value, tr.querySelector('input').value].join(' | ')));
for (const f of ['danfe.pdf', 'nfce.pdf']) {
  await p.click('[data-act=nota]'); await p.setInputFiles('#nfp', D + f);
  await p.waitForFunction(() => /itens lidos|Não/.test(document.querySelector('#ns').textContent), null, { timeout: 20000 });
  console.log(f, '→', await p.textContent('#ns')); console.log((await rows()).join('\n'));
  got[f] = await rows();
  await p.click('.md #nx');
}
assert(JSON.stringify(got['danfe.pdf']) === JSON.stringify(['QUEIJO MUSSARELA FATIADA · 5 kg × R$ 58,90 | Mussarela | 58.9','QJ PARMESAO RALADO 1KG · 2 un × R$ 95,00 | Parmesão | 95','AZEITE EXTRA VIRGEM 500ML · 6 un × R$ 21,50 | Azeite | 43','TOMATE ITALIANO · 1.200 kg × R$ 8,50 | Tomate italiano | 8.5']), 'DANFE');
assert(JSON.stringify(got['nfce.pdf']) === JSON.stringify(['MANTEIGA COM SAL 200G · 2 un × R$ 12,90 | Manteiga | 64.5','BANANA PRATA · 1,35 kg × R$ 6,99 | Banana | 6.99']), 'NFC-e');
assert(!errs.length, 'erros: ' + errs); console.log('PDF LOCAL OK'); await b.close(); process.exit(0);
