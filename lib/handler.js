// Lógica pura da API do app Jorge Heleno (sem Vercel, sem Supabase, sem Claude).
// Fonte da verdade: docs/ESPECIFICACAO.md (§1.1 operações, §1.2 caminhos, §3 autorização, §4 sessão).
//
// Uso:
//   const handle = createHandler({ store, auth, nota, env, now });
//   const { status, body } = await handle({ method: 'POST', headers: { authorization: 'Bearer ...' }, body: { op, ... } });
//
// ─── Interfaces injetadas ──────────────────────────────────────────────────────
// Datas são sempre números (milissegundos desde a época, como Date.now()).
//
// store (lib/supabase.js → createSupabaseStore; test/fakes.js → createFakeStore):
//   getDoc(col, id)                    → Promise<object|null>        valor do doc ou null
//   listDocs(col)                      → Promise<{[id]: object}>     todos os docs da coleção ({} se vazia)
//   setDoc(col, id, value, ownerId)    → Promise<void>               substitui o doc inteiro (upsert)
//   mergeDoc(col, id, patch, ownerId)  → Promise<void>               merge raso atômico; cria se não existir
//   delDoc(col, id)                    → Promise<void>               apaga (não falha se não existir)
//   version()                          → Promise<string|number>      muda a cada escrita em jh_docs
//   createSession({tokenHash, userId, email, createdAt, expiresAt, lastUsedAt}) → Promise<void>
//   getSession(tokenHash)              → Promise<{userId, email, expiresAt, lastUsedAt}|null>
//   touchSession(tokenHash, {lastUsedAt, expiresAt}) → Promise<void>
//   deleteSession(tokenHash)           → Promise<void>
//   deleteExpiredSessions(nowMs)       → Promise<void>
//
// auth (lib/supabase.js → createSupabaseAuth; test/fakes.js → createFakeAuth):
//   createUser(email, password) → Promise<{uid, email}>
//       lança ApiError(400,'EMAIL_EXISTS') | ApiError(400,'WEAK_PASSWORD') | ApiError(429,'TOO_MANY_ATTEMPTS_TRY_LATER')
//   signIn(email, password)     → Promise<{uid, email}>
//       lança ApiError(400,'INVALID_LOGIN_CREDENTIALS') | ApiError(429,'TOO_MANY_ATTEMPTS_TRY_LATER')
//   deleteUser(uid)             → Promise<void>   só usado se o cadastro criar, por engano, um e-mail admin
//
// nota (lib/nota.js → createNota; test/fakes.js → createFakeNota) — opcional:
//   enabled                     → boolean   false quando não há ANTHROPIC_API_KEY (→ 503 unavailable)
//   read({prompt, images})      → Promise<object>   JSON já parseado da resposta da IA
//       lança ApiError (502 refused / 502 bad_ai_output / 429 / 503 / 504 ...)
//
// env: objeto no formato de process.env (ADMIN_EMAILS, ALLOW_SIGNUP, SESSION_DAYS).
// now: () => número em ms (padrão Date.now) — injetável para testar expiração.

import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from './errors.js';

export { ApiError };

export const PATH_RE = /^(master|shared|clients|users)(\/[A-Za-z0-9_-]{1,64})?$/;
// users/<uid>_<wsId>: cardápio próprio de um usuário. Fica guardado na coleção `clients` do banco
// (a restrição de `col` na tabela não muda, então não há migration nova); o "_" no id separa esses
// docs dos docs de atividade, que usam só o uid.
export const WS_DOC_RE = /^([A-Za-z0-9-]{1,40})_([A-Za-z0-9]{1,20})$/;
const WS_STORE_COL = 'clients';
export const MAX_VALUE_BYTES = 2 * 1024 * 1024; // 2 MB serializado
export const NOTA_MAX_IMAGES = 4;
export const NOTA_MAX_IMAGE_CHARS = 5 * 1024 * 1024; // 5 MB em base64
export const NOTA_MAX_PROMPT = 60000; // cabe o texto de um DANFE longo (PDF) + lista de insumos
export const NOTA_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const DAY = 24 * 60 * 60 * 1000;

// E-mail sempre em minúsculas e sem espaços.
export const normEmail = (e) => (typeof e === 'string' ? e.replace(/\s+/g, '').toLowerCase() : '');
export const hashToken = (tok) => createHash('sha256').update(String(tok)).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

// Aceita vírgula, ponto e vírgula, espaço ou quebra de linha entre os e-mails, e ignora aspas
// (erros comuns ao colar a lista no painel da Vercel).
export const parseAdmins = (s) =>
  String(s || '')
    .replace(/["'`]/g, '')
    .split(/[,;\s]+/)
    .map(normEmail)
    .filter(Boolean);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (msg) => new ApiError(400, 'invalid-argument', msg);
const denied = (msg = 'Sem permissão.') => new ApiError(403, 'permission-denied', msg);

// Divide e valida o path: {col, id|null}.
export function parsePath(path) {
  if (typeof path !== 'string' || !PATH_RE.test(path)) throw bad('Caminho inválido.');
  const [col, id] = path.split('/');
  return { col, id: id || null };
}

function checkValue(value) {
  if (!isPlainObject(value)) throw bad('O valor precisa ser um objeto JSON.');
  const size = Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (size > MAX_VALUE_BYTES) throw new ApiError(413, 'too-large', 'Documento maior que 2 MB.');
}

// O doc de shared/ é visível ao cliente se `to` contiver o e-mail dele ou "todos".
const matchesTo = (t, email) => { const n = normEmail(t); return n === 'todos' || n === email; };
const visibleTo = (doc, email) =>
  isPlainObject(doc) && Array.isArray(doc.to) && doc.to.some((t) => matchesTo(t, email));
// Para o cliente, `to` vem reduzido às entradas que o incluem: não expõe os e-mails dos outros
// destinatários. Os valores voltam normalizados, pois o frontend compara com `===`.
const forClient = (doc, email) => ({ ...doc, to: [...new Set(doc.to.filter((t) => matchesTo(t, email)).map(normEmail))] });

// clients/<uid> é o único documento gravado por clientes e lido por administradores: a aba
// "Atividade ao vivo" interpola campos de `log` em HTML (ex.: `data-adopt="...|${x.nw}"` sem esc)
// e faz Object.assign({e: email}, item). Por isso cada item de `log` é normalizado aqui:
// números finitos nos campos numéricos, strings curtas nos textuais e nenhuma outra chave.
export const CLIENT_LOG_MAX = 80;
const LOG_NUM = ['old', 'nw', 't'];
const LOG_STR = ['k', 'f', 'd', 'w', 'wn'];
const toNum = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const toStr = (v) => (v == null ? '' : typeof v === 'object' ? '' : String(v)).slice(0, 200);
// "__proto__" como nome de insumo faria `w.ing[x.k]` apontar para Object.prototype no painel do
// admin e "Adotar no mestre" gravaria `p` no protótipo de todos os objetos (poluição de protótipo).
const badKey = (k) => k === '__proto__';
export function sanitizeClientLog(log) {
  if (!Array.isArray(log)) return [];
  return log
    .filter((x) => isPlainObject(x) && !badKey(toStr(x.k)))
    .slice(-CLIENT_LOG_MAX)
    .map((x) => {
      const o = {};
      for (const k of LOG_STR) if (k in x) o[k] = toStr(x[k]);
      for (const k of LOG_NUM) o[k] = toNum(x[k]);
      return o;
    });
}

// clients/<uid> inteiro: só as chaves que o frontend grava ({email, prices, log, t}), `prices` como
// {insumo: {p, t}} com números e um teto de tamanho. O admin baixa a coleção inteira a cada mudança
// (polling) e a resposta da Vercel tem limite de 4,5 MB: sem teto, poucos cadastros com docs de
// 2 MB derrubariam a "Atividade ao vivo".
export const CLIENT_PRICES_MAX = 2000;
export const CLIENT_DOC_MAX_BYTES = 256 * 1024;
export function sanitizePrices(prices) {
  const out = {};
  if (!isPlainObject(prices)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(prices)) {
    if (n >= CLIENT_PRICES_MAX) break;
    if (!isPlainObject(v) || badKey(k) || !k || k.length > 200) continue;
    out[k] = { p: toNum(v.p), t: toNum(v.t) };
    n += 1;
  }
  return out;
}
export function sanitizeClientDoc(value) {
  const o = {};
  if ('prices' in value) o.prices = sanitizePrices(value.prices);
  if ('log' in value) o.log = sanitizeClientLog(value.log);
  if ('t' in value) o.t = toNum(value.t);
  return o;
}

// Cardápio gravado por um usuário e aberto pelos administradores: o frontend interpola ids e
// números sem escape em atributos HTML (data-a="${d.id}", value="${q}", <option value="${w.id}">).
// Por isso o servidor reconstrói o cardápio só com os campos conhecidos: ids seguros, números
// finitos e textos (que o frontend escapa). Campos desconhecidos são descartados.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const WS_MAX_DISHES = 3000;
export const WS_MAX_ING = 5000;
const str = (v, max = 300) => (v == null || typeof v === 'object' ? '' : String(v)).slice(0, max);
const rid = () => randomBytes(6).toString('base64url').replace(/[_-]/g, 'x');
export function sanitizeWorkspace(w) {
  if (!isPlainObject(w)) throw bad('Cardápio inválido.');
  const cmv = toNum(w.cmv);
  const out = { id: SAFE_ID.test(String(w.id)) ? String(w.id) : rid(), name: str(w.name, 200) || 'Cardápio', cmv: cmv > 0 ? cmv : 26 };
  if ('pp' in w) out.pp = toNum(w.pp);
  out.ing = {};
  if (isPlainObject(w.ing)) {
    let n = 0;
    for (const [k, g] of Object.entries(w.ing)) {
      if (n >= WS_MAX_ING) break;
      if (!isPlainObject(g) || badKey(k) || !k || k.length > 200) continue;
      const o = { u: ['kg', 'l', 'un'].includes(g.u) ? g.u : 'kg', p: toNum(g.p) };
      if (typeof g.src === 'string' && SAFE_ID.test(g.src)) o.src = g.src;
      out.ing[k] = o;
      n += 1;
    }
  }
  out.dishes = (Array.isArray(w.dishes) ? w.dishes : [])
    .filter(isPlainObject)
    .slice(0, WS_MAX_DISHES)
    .map((d) => {
      const o = {
        id: SAFE_ID.test(String(d.id)) ? String(d.id) : rid(),
        c: str(d.c, 200), n: str(d.n, 200), y: str(d.y, 200), nt: str(d.nt, 5000), s: toNum(d.s),
        i: (Array.isArray(d.i) ? d.i : []).filter((x) => Array.isArray(x) && !badKey(str(x[0], 200))).slice(0, 500).map((x) => [str(x[0], 200), toNum(x[1])]),
      };
      if ('yg' in d) o.yg = toNum(d.yg);
      if (d.pq != null && Number.isFinite(Number(d.pq))) o.pq = Number(d.pq);
      return o;
    });
  out.cats = (Array.isArray(w.cats) ? w.cats : []).slice(0, 500).map((c) => str(c, 200)).filter(Boolean);
  if (isPlainObject(w.m)) {
    out.m = {};
    for (const k of ['l', 'r']) {
      if (!isPlainObject(w.m[k])) continue;
      out.m[k] = {};
      for (const f of ['f', 'h', 's', 'y', 'a', 'b', 'u']) if (f in w.m[k]) out.m[k][f] = toNum(w.m[k][f]);
    }
  }
  return out;
}
// users/<id>: {data: "<JSON do cardápio>", name, cid, by, t, email} ou lápide {del:true, cid, by, t, email}.
function sanitizeWsDoc(value, email) {
  const base = { cid: str(value.cid, 64), by: str(value.by, 254), t: toNum(value.t), email };
  if (value.del === true) return { ...base, del: true };
  if (typeof value.data !== 'string') throw bad('Cardápio ausente.');
  let w;
  try {
    w = JSON.parse(value.data);
  } catch {
    throw bad('Cardápio inválido.');
  }
  const ws = sanitizeWorkspace(w);
  return { ...base, data: JSON.stringify(ws), name: ws.name };
}

export function createHandler({ store, auth, nota = null, env = {}, now = Date.now } = {}) {
  if (!store || !auth) throw new Error('createHandler: store e auth são obrigatórios');
  const admins = parseAdmins(env.ADMIN_EMAILS);
  const isAdmin = (email) => admins.includes(normEmail(email));
  const allowSignup = String(env.ALLOW_SIGNUP ?? 'true').trim().toLowerCase() !== 'false';
  const sessionDays = Number(env.SESSION_DAYS) > 0 ? Number(env.SESSION_DAYS) : 30;
  const sessionMs = sessionDays * DAY;

  // ── sessão ──
  async function openSession(user) {
    const token = newToken();
    const t = now();
    await store.createSession({
      tokenHash: hashToken(token),
      userId: user.uid,
      email: normEmail(user.email),
      createdAt: t,
      expiresAt: t + sessionMs,
      lastUsedAt: t,
    });
    return { token, uid: user.uid, email: normEmail(user.email) };
  }

  async function requireSession(headers) {
    const h = headers.authorization || headers.Authorization || '';
    const m = /^Bearer\s+(\S+)\s*$/i.exec(String(h));
    if (!m) throw new ApiError(401, 'unauthenticated', 'Faça login novamente.');
    const tokenHash = hashToken(m[1]);
    const s = await store.getSession(tokenHash);
    const t = now();
    if (!s || !(s.expiresAt > t)) {
      if (s) await store.deleteSession(tokenHash).catch(() => {});
      throw new ApiError(401, 'unauthenticated', 'Sessão expirada. Faça login novamente.');
    }
    // Renovação deslizante: no máximo uma escrita por dia por sessão.
    if (!(s.lastUsedAt > t - DAY)) {
      await store.touchSession(tokenHash, { lastUsedAt: t, expiresAt: t + sessionMs });
    }
    const email = normEmail(s.email);
    return { uid: s.userId, email, admin: isAdmin(email) };
  }

  // ── operações públicas ──
  async function register(body) {
    if (!allowSignup) throw new ApiError(403, 'signup-disabled', 'Cadastro desativado. Fale com o administrador.');
    const email = normEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    // Só ASCII: o Supabase Auth (Go) normaliza maiúsculas de outro jeito que o JS (ex.: "İ" vira "i"
    // em Go e "i̇" em JS); um e-mail não-ASCII poderia passar pela checagem de admin abaixo e ser
    // gravado no Supabase igual ao e-mail de um admin ainda não criado.
    if (!/^[\x21-\x7e]+$/.test(email) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) throw new ApiError(400, 'INVALID_EMAIL', 'E-mail inválido.');
    // Admins são criados pelo painel do Supabase: ninguém "toma" um e-mail admin pelo app.
    if (isAdmin(email)) throw new ApiError(400, 'EMAIL_EXISTS', 'Este e-mail já tem cadastro.');
    if (password.length < 6) throw new ApiError(400, 'WEAK_PASSWORD', 'Senha fraca: use pelo menos 6 caracteres.');
    if (password.length > 72) throw new ApiError(400, 'WEAK_PASSWORD', 'Senha longa demais (máx. 72 caracteres).');
    const user = await auth.createUser(email, password);
    // Defesa extra: o e-mail que o Supabase gravou é o que vale para a autorização. Se for de admin,
    // a conta recém-criada é apagada: deixá-la lá permitiria `login` (com a senha que o atacante
    // escolheu) e daria sessão de admin.
    if (isAdmin(user.email)) {
      try {
        await auth.deleteUser(user.uid);
      } catch (e) {
        console.error('[jh] ALERTA: conta com e-mail de admin criada pelo cadastro e não apagada:', user.uid, e);
      }
      throw new ApiError(400, 'EMAIL_EXISTS', 'Este e-mail já tem cadastro.');
    }
    return openSession(user);
  }

  async function login(body) {
    const email = normEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) throw new ApiError(400, 'INVALID_LOGIN_CREDENTIALS', 'E-mail ou senha incorretos.');
    const user = await auth.signIn(email, password);
    // Limpeza oportunista de sessões vencidas (falha aqui não impede o login).
    await store.deleteExpiredSessions(now()).catch(() => {});
    return openSession(user);
  }

  // ── documentos ──
  // Dono de users/<uid>_<wsId> (null se o id não tiver esse formato).
  const wsOwner = (id) => { const m = WS_DOC_RE.exec(String(id)); return m ? m[1] : null; };

  async function get(s, body) {
    const { col, id } = parsePath(body.path);
    if (col === 'master') {
      if (!s.admin) throw denied();
      return { value: id ? await store.getDoc(col, id) : await store.listDocs(col) };
    }
    if (col === 'shared') {
      if (id) {
        const doc = await store.getDoc(col, id);
        if (s.admin) return { value: doc };
        return { value: visibleTo(doc, s.email) ? forClient(doc, s.email) : null };
      }
      const all = await store.listDocs(col);
      if (s.admin) return { value: all };
      const out = {};
      for (const [k, d] of Object.entries(all)) if (visibleTo(d, s.email)) out[k] = forClient(d, s.email);
      return { value: out };
    }
    if (col === 'users') {
      if (id) {
        if (!s.admin && wsOwner(id) !== s.uid) throw denied();
        return { value: await store.getDoc(WS_STORE_COL, id) };
      }
      const all = await store.listDocs(WS_STORE_COL);
      const out = {};
      for (const [k, d] of Object.entries(all)) {
        const owner = wsOwner(k);
        if (owner && (s.admin || owner === s.uid)) out[k] = d;
      }
      return { value: out };
    }
    // clients
    if (id) {
      if (!s.admin && id !== s.uid) throw denied();
      return { value: await store.getDoc(col, id) };
    }
    if (!s.admin) throw denied();
    // Só os docs de atividade (id = uid); os cardápios dos usuários saem por `users`.
    const all = await store.listDocs(col);
    const out = {};
    for (const [k, d] of Object.entries(all)) if (!k.includes('_')) out[k] = d;
    return { value: out };
  }

  // set (replace=true) e update (replace=false)
  async function write(s, body, replace) {
    const { col, id } = parsePath(body.path);
    if (!id) throw bad('Não é possível gravar uma coleção inteira.');
    checkValue(body.value);
    let value = { ...body.value };
    if (col === 'users') {
      const owner = wsOwner(id);
      if (!owner) throw bad('Caminho inválido.');
      if (!s.admin && owner !== s.uid) throw denied();
      if (!replace) throw bad('Use set para gravar um cardápio.');
      // O e-mail do doc é sempre o do dono: quando um admin edita, mantém o que já estava.
      let email = s.email;
      if (owner !== s.uid) {
        const cur = await store.getDoc(WS_STORE_COL, id);
        email = normEmail(cur && cur.email);
      }
      const doc = sanitizeWsDoc(value, email);
      await store.setDoc(WS_STORE_COL, id, doc, s.uid);
      return { ok: true };
    }
    if (col === 'master') {
      if (!s.admin) throw denied();
    } else if (col === 'shared') {
      if (!s.admin) throw denied();
      if (replace) value.owner = s.email; // dono = quem gravou
    } else {
      // clients/<uid>: só o próprio usuário grava; e-mail vem da sessão.
      if (id !== s.uid) throw denied();
      value = { ...sanitizeClientDoc(value), email: s.email };
      if (Buffer.byteLength(JSON.stringify(value), 'utf8') > CLIENT_DOC_MAX_BYTES)
        throw new ApiError(413, 'too-large', 'Documento do cliente maior que 256 KB.');
    }
    if (replace) await store.setDoc(col, id, value, s.uid);
    else await store.mergeDoc(col, id, value, s.uid);
    return { ok: true };
  }

  async function del(s, body) {
    const { col, id } = parsePath(body.path);
    if (!id) throw bad('Não é possível apagar uma coleção inteira.');
    if (col === 'users') {
      const owner = wsOwner(id);
      if (!owner) throw bad('Caminho inválido.');
      if (!s.admin && owner !== s.uid) throw denied();
      await store.delDoc(WS_STORE_COL, id);
      return { ok: true };
    }
    if (col === 'clients') {
      if (!s.admin && id !== s.uid) throw denied();
    } else if (!s.admin) throw denied();
    await store.delDoc(col, id);
    return { ok: true };
  }

  async function readNota(body) {
    if (!nota || nota.enabled === false) {
      throw new ApiError(503, 'unavailable', 'Leitura automática indisponível. Lance manualmente.');
    }
    const { prompt } = body;
    const images = body.images === undefined ? [] : body.images;
    if (typeof prompt !== 'string' || !prompt.trim()) throw bad('prompt ausente.');
    if (prompt.length > NOTA_MAX_PROMPT) throw bad('prompt longo demais.');
    if (!Array.isArray(images) || images.length > NOTA_MAX_IMAGES) throw bad(`Envie até ${NOTA_MAX_IMAGES} imagens.`);
    const clean = images.map((im) => {
      if (!isPlainObject(im) || !NOTA_MEDIA_TYPES.includes(im.media_type)) throw bad('Tipo de imagem não suportado.');
      if (typeof im.data !== 'string' || !im.data || !/^[A-Za-z0-9+/=\r\n]+$/.test(im.data)) throw bad('Imagem inválida.');
      if (im.data.length > NOTA_MAX_IMAGE_CHARS) throw new ApiError(413, 'too-large', 'Imagem maior que 5 MB.');
      return { media_type: im.media_type, data: im.data.replace(/[\r\n]/g, '') };
    });
    const json = await nota.read({ prompt, images: clean });
    return { json };
  }

  // ── despacho ──
  async function dispatch(req) {
    if ((req.method || 'POST').toUpperCase() !== 'POST') throw new ApiError(405, 'method-not-allowed', 'Use POST.');
    const body = req.body;
    if (!isPlainObject(body) || typeof body.op !== 'string') throw bad('Corpo JSON {op, ...} esperado.');
    const headers = req.headers || {};
    switch (body.op) {
      case 'register':
        return register(body);
      case 'login':
        return login(body);
    }
    const OPS = ['me', 'ver', 'get', 'set', 'update', 'del', 'nota'];
    if (!OPS.includes(body.op)) throw bad('Operação desconhecida.');
    const s = await requireSession(headers);
    switch (body.op) {
      case 'me':
        return { uid: s.uid, email: s.email, admin: s.admin };
      case 'ver':
        return { v: String(await store.version()) };
      case 'get':
        return get(s, body);
      case 'set':
        return write(s, body, true);
      case 'update':
        return write(s, body, false);
      case 'del':
        return del(s, body);
      case 'nota':
        return readNota(body);
    }
  }

  return async function handle(req = {}) {
    try {
      return { status: 200, body: await dispatch(req) };
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, body: { error: e.message, code: e.code } };
      console.error('[jh] erro interno:', e);
      return { status: 500, body: { error: 'Erro interno do servidor.', code: 'internal' } };
    }
  };
}
