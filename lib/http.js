// Adapta handle({method, headers, body}) → {status, body} para (req, res) do Node.
// Funciona na Vercel (req.body já parseado) e num http.createServer puro (lê o corpo).
const MAX_BODY = 25 * 1024 * 1024;

async function readBody(req) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {};
    if (Buffer.isBuffer(req.body)) return req.body.length ? JSON.parse(req.body.toString('utf8')) : {};
    return req.body;
  }
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > MAX_BODY) throw new Error('too-large');
    chunks.push(c);
  }
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}

export function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function toNodeHandler(getHandle) {
  return async function nodeHandler(req, res) {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return e.message === 'too-large'
        ? sendJson(res, 413, { error: 'Requisição grande demais.', code: 'too-large' })
        : sendJson(res, 400, { error: 'JSON inválido.', code: 'invalid-argument' });
    }
    let handle;
    try {
      handle = await getHandle();
    } catch (e) {
      console.error('[jh] configuração:', e);
      return sendJson(res, 500, { error: 'Servidor mal configurado.', code: 'misconfigured' });
    }
    const out = await handle({ method: req.method, headers: req.headers || {}, body });
    return sendJson(res, out.status, out.body);
  };
}
