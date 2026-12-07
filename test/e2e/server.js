// Servidor local para o teste ponta a ponta: serve public/, /config.js (api/config.js) e /api/jh
// (lib/handler.js com adaptadores em memória de test/fakes.js). Sem Supabase e sem Claude.
//
//   node test/e2e/server.js            → http://127.0.0.1:8787 (admin: admin@jh.test / admin123)
//   import { startServer } from './server.js'; const s = await startServer({ port: 0 });
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHandler } from '../../lib/handler.js';
import { toNodeHandler } from '../../lib/http.js';
import { configScript } from '../../api/config.js';
import { createFakeDeps } from '../fakes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

export const ADMIN = { email: 'admin@jh.test', password: 'admin123' };

export async function startServer({ port = 8787, host = '127.0.0.1', env = {}, nota } = {}) {
  const deps = createFakeDeps({ env: { ADMIN_EMAILS: ADMIN.email, POLL_MS: '1000', ...env }, nota });
  await deps.auth.addUser(ADMIN.email, ADMIN.password); // admin criado "pelo painel"
  const handle = createHandler(deps);
  const api = toNodeHandler(() => handle);
  const log = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/api/jh') {
        const end = res.end.bind(res);
        res.end = (b) => { log.push({ status: res.statusCode, at: Date.now() }); return end(b); };
        return await api(req, res);
      }
      if (url.pathname === '/config.js') {
        res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
        return res.end(configScript(deps.env));
      }
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.resolve(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
      const buf = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      return res.end(buf);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'EISDIR') { res.writeHead(404); return res.end('not found'); }
      console.error(e);
      res.writeHead(500);
      return res.end('erro');
    }
  });
  await new Promise((r) => server.listen(port, host, r));
  const { port: p } = server.address();
  return { url: `http://${host}:${p}`, server, deps, log, close: () => new Promise((r) => server.close(r)) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startServer({ port: Number(process.env.PORT) || 8787 });
  console.log(`e2e: ${s.url}  (admin ${ADMIN.email} / ${ADMIN.password})`);
}
