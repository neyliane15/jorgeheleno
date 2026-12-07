// Função Vercel: POST /api/jh  →  lib/handler.js (regras) com Supabase + Claude reais.
import { createHandler } from '../lib/handler.js';
import { createAdminClient, createSupabaseStore, createSupabaseAuth } from '../lib/supabase.js';
import { createNota } from '../lib/nota.js';
import { toNodeHandler } from '../lib/http.js';

let cached = null; // reaproveitado entre invocações na mesma instância

function build() {
  if (cached) return cached;
  const env = process.env;
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Defina SUPABASE_URL e SUPABASE_SECRET_KEY');
  if (!env.ADMIN_EMAILS) console.warn('[jh] ADMIN_EMAILS vazio: ninguém será administrador');
  const admin = createAdminClient(url, key);
  cached = createHandler({
    store: createSupabaseStore(admin),
    auth: createSupabaseAuth({ url, key, admin }),
    nota: createNota({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL }),
    env,
  });
  return cached;
}

const node = toNodeHandler(build);

export default async function handler(req, res) {
  return node(req, res);
}
