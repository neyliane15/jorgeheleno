// Função Vercel: GET /config.js (rewrite → /api/config). Gera window.JH_CFG a partir do ambiente,
// para que a lista de admins da interface e a do servidor sejam a mesma (ADMIN_EMAILS).
import { parseAdmins } from '../lib/handler.js';

export function configScript(env = process.env) {
  const poll = Number(env.POLL_MS) >= 1000 ? Math.floor(Number(env.POLL_MS)) : 5000;
  const cfg = { api: '/api/jh', admins: parseAdmins(env.ADMIN_EMAILS), poll };
  // \u003c evita que um "<" feche uma tag <script> se o arquivo for embutido no HTML.
  return `window.JH_CFG=${JSON.stringify(cfg).replace(/</g, '\\u003c')};\n`;
}

export default async function handler(req, res) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(configScript(process.env));
}
