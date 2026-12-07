// Adaptadores em memória, fiéis às interfaces de lib/handler.js (e ao comportamento do banco:
// versão muda a cada escrita, merge raso, upsert, sessões com hash). Usados pelos testes unitários
// e pelo e2e do revisor com o frontend real.
//
//   import { createFakeDeps } from './fakes.js';
//   const deps = createFakeDeps({ env: { ADMIN_EMAILS: 'adm@x.com' } });
//   await deps.auth.addUser('adm@x.com', 'segredo1');       // admins são criados "pelo painel"
//   const handle = createHandler(deps);                      // deps = {store, auth, nota, env, now}
//   const { status, body } = await handle({ method: 'POST', headers: {}, body: { op: 'login', email, password } });
import { randomUUID } from 'node:crypto';
import { ApiError } from '../lib/errors.js';
import { parseAiJson } from '../lib/nota.js';

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

export function createFakeStore() {
  const docs = new Map(); // "col/id" → {col, id, value, ownerId, updatedAt}
  const sessions = new Map(); // tokenHash → {userId, email, createdAt, expiresAt, lastUsedAt}
  let ver = 0;
  const bump = () => {
    ver += 1;
  };
  const k = (col, id) => `${col}/${id}`;
  return {
    // inspeção direta (para testes)
    docs,
    sessions,
    calls: [],

    async getDoc(col, id) {
      const d = docs.get(k(col, id));
      return d ? clone(d.value) : null;
    },
    async listDocs(col) {
      const out = {};
      for (const d of docs.values()) if (d.col === col) out[d.id] = clone(d.value);
      return out;
    },
    async setDoc(col, id, value, ownerId) {
      this.calls.push(['setDoc', col, id]);
      docs.set(k(col, id), { col, id, value: clone(value), ownerId: ownerId ?? null, updatedAt: Date.now() });
      bump();
    },
    async mergeDoc(col, id, patch, ownerId) {
      this.calls.push(['mergeDoc', col, id]);
      const cur = docs.get(k(col, id));
      const value = Object.assign({}, cur ? cur.value : {}, clone(patch)); // como jsonb ||
      docs.set(k(col, id), { col, id, value, ownerId: ownerId ?? null, updatedAt: Date.now() });
      bump();
    },
    async delDoc(col, id) {
      this.calls.push(['delDoc', col, id]);
      docs.delete(k(col, id));
      bump(); // o trigger FOR EACH STATEMENT dispara mesmo sem linhas afetadas
    },
    async version() {
      return String(ver);
    },
    async createSession(s) {
      if (sessions.has(s.tokenHash)) throw new Error('token_hash duplicado');
      sessions.set(s.tokenHash, {
        userId: s.userId,
        email: s.email,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        lastUsedAt: s.lastUsedAt,
      });
    },
    async getSession(tokenHash) {
      const s = sessions.get(tokenHash);
      return s ? { userId: s.userId, email: s.email, expiresAt: s.expiresAt, lastUsedAt: s.lastUsedAt } : null;
    },
    async touchSession(tokenHash, { lastUsedAt, expiresAt }) {
      const s = sessions.get(tokenHash);
      if (s) Object.assign(s, { lastUsedAt, expiresAt });
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
    },
    async deleteExpiredSessions(nowMs) {
      for (const [h, s] of sessions) if (s.expiresAt < nowMs) sessions.delete(h);
    },
  };
}

// Usuários em memória. Simula o Supabase Auth: senha mínima 6, e-mail único, opcional rate limit.
export function createFakeAuth({ users = [], minPassword = 6, maxAttempts = Infinity } = {}) {
  const byEmail = new Map(); // email → {uid, email, password}
  const fails = new Map();
  const add = (email, password, uid = randomUUID()) => {
    const e = String(email).trim().toLowerCase();
    const u = { uid, email: e, password };
    byEmail.set(e, u);
    return { uid, email: e };
  };
  for (const u of users) add(u.email, u.password, u.uid);
  return {
    users: byEmail,
    // cria usuário "pelo painel" (sem as regras de cadastro do app) — útil para admins
    async addUser(email, password, uid) {
      return add(email, password, uid);
    },
    async createUser(email, password) {
      if (byEmail.has(email)) throw new ApiError(400, 'EMAIL_EXISTS', 'Este e-mail já tem cadastro.');
      if (String(password).length < minPassword) throw new ApiError(400, 'WEAK_PASSWORD', 'Senha fraca.');
      return add(email, password);
    },
    async deleteUser(uid) {
      for (const [e, u] of byEmail) if (u.uid === uid) byEmail.delete(e);
    },
    async signIn(email, password) {
      const n = fails.get(email) || 0;
      if (n >= maxAttempts) throw new ApiError(429, 'TOO_MANY_ATTEMPTS_TRY_LATER', 'Muitas tentativas.');
      const u = byEmail.get(email);
      if (!u || u.password !== password) {
        fails.set(email, n + 1);
        throw new ApiError(400, 'INVALID_LOGIN_CREDENTIALS', 'E-mail ou senha incorretos.');
      }
      fails.delete(email);
      return { uid: u.uid, email: u.email };
    },
  };
}

// nota falsa. Opções:
//   enabled: false        → o handler responde 503 (como sem ANTHROPIC_API_KEY)
//   text: string          → simula o texto devolvido pela IA (passa por parseAiJson, como o real)
//   json: objeto          → resposta pronta
//   fn: async ({prompt, images}) => objeto
// Registra as chamadas em `calls`.
export function createFakeNota({ enabled = true, text, json, fn } = {}) {
  const calls = [];
  return {
    enabled,
    calls,
    async read(args) {
      calls.push(args);
      if (fn) return fn(args);
      if (text !== undefined) return parseAiJson(text);
      return clone(json ?? { fornecedor: 'Fornecedor Teste', data: null, itens: [] });
    },
  };
}

// Relógio controlável: clock.now() e clock.advance(ms).
export function createClock(start = Date.UTC(2026, 0, 1)) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
      return t;
    },
    set: (ms) => {
      t = ms;
    },
  };
}

// Tudo junto, pronto para createHandler(deps).
export function createFakeDeps({ env = {}, nota, clock = createClock(Date.now()), users = [] } = {}) {
  return {
    store: createFakeStore(),
    auth: createFakeAuth({ users }),
    nota: nota === undefined ? createFakeNota() : nota,
    env: { ADMIN_EMAILS: '', ALLOW_SIGNUP: 'true', SESSION_DAYS: '30', ...env },
    now: clock.now,
    clock,
  };
}
