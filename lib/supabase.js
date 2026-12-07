// Adaptadores reais de store/auth sobre o Supabase (Postgres + Auth).
// Interfaces documentadas no topo de lib/handler.js. Tabelas/funções: supabase/migrations/0001_init.sql.
//
// ⚠️ O cliente "admin" (chave secreta) NUNCA chama signInWithPassword: o supabase-js passaria a
// usar o JWT do usuário nas consultas seguintes e a RLS (sem policies) bloquearia tudo.
// O login usa um cliente descartável, criado por requisição.
import { createClient } from '@supabase/supabase-js';
import { ApiError } from './errors.js';

const OPTS = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

export function createAdminClient(url, key) {
  if (!url || !key) throw new Error('SUPABASE_URL e SUPABASE_SECRET_KEY são obrigatórias');
  return createClient(url, key, OPTS);
}

const iso = (ms) => new Date(ms).toISOString();
const ms = (v) => (v == null ? null : new Date(v).getTime());

function check(error, what) {
  if (error) {
    const e = new Error(`Supabase (${what}): ${error.message || error.code || 'erro'}`);
    e.cause = error;
    throw e;
  }
}

export function createSupabaseStore(db) {
  return {
    async getDoc(col, id) {
      const { data, error } = await db.from('jh_docs').select('value').eq('col', col).eq('id', id).maybeSingle();
      check(error, 'getDoc');
      return data ? data.value : null;
    },
    async listDocs(col) {
      const { data, error } = await db.from('jh_docs').select('id,value').eq('col', col);
      check(error, 'listDocs');
      const out = {};
      for (const r of data || []) out[r.id] = r.value;
      return out;
    },
    async setDoc(col, id, value, ownerId) {
      const { error } = await db
        .from('jh_docs')
        .upsert({ col, id, value, owner_id: ownerId || null, updated_at: new Date().toISOString() }, { onConflict: 'col,id' });
      check(error, 'setDoc');
    },
    async mergeDoc(col, id, patch, ownerId) {
      const { error } = await db.rpc('jh_merge_doc', { p_col: col, p_id: id, p_patch: patch, p_owner: ownerId || null });
      check(error, 'mergeDoc');
    },
    async delDoc(col, id) {
      const { error } = await db.from('jh_docs').delete().eq('col', col).eq('id', id);
      check(error, 'delDoc');
    },
    async version() {
      const { data, error } = await db.rpc('jh_version');
      check(error, 'version');
      return String(data ?? 0);
    },
    async createSession({ tokenHash, userId, email, createdAt, expiresAt, lastUsedAt }) {
      const { error } = await db.from('jh_sessions').insert({
        token_hash: tokenHash,
        user_id: userId,
        email,
        created_at: iso(createdAt),
        expires_at: iso(expiresAt),
        last_used_at: iso(lastUsedAt),
      });
      check(error, 'createSession');
    },
    async getSession(tokenHash) {
      const { data, error } = await db
        .from('jh_sessions')
        .select('user_id,email,expires_at,last_used_at')
        .eq('token_hash', tokenHash)
        .maybeSingle();
      check(error, 'getSession');
      if (!data) return null;
      return { userId: data.user_id, email: data.email, expiresAt: ms(data.expires_at), lastUsedAt: ms(data.last_used_at) };
    },
    async touchSession(tokenHash, { lastUsedAt, expiresAt }) {
      const { error } = await db
        .from('jh_sessions')
        .update({ last_used_at: iso(lastUsedAt), expires_at: iso(expiresAt) })
        .eq('token_hash', tokenHash);
      check(error, 'touchSession');
    },
    async deleteSession(tokenHash) {
      const { error } = await db.from('jh_sessions').delete().eq('token_hash', tokenHash);
      check(error, 'deleteSession');
    },
    async deleteExpiredSessions(nowMs) {
      const { error } = await db.from('jh_sessions').delete().lt('expires_at', iso(nowMs));
      check(error, 'deleteExpiredSessions');
    },
  };
}

const tooMany = () => new ApiError(429, 'TOO_MANY_ATTEMPTS_TRY_LATER', 'Muitas tentativas. Aguarde alguns minutos.');
const isRate = (err) => err.status === 429 || /rate_limit/.test(String(err.code || ''));

// url/key: para o login cria-se um cliente novo a cada chamada (sem sessão persistida).
export function createSupabaseAuth({ url, key, admin = createAdminClient(url, key) }) {
  return {
    async createUser(email, password) {
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) {
        const code = String(error.code || '');
        if (code === 'email_exists' || code === 'user_already_exists' || error.status === 409 || /already (been )?registered|already exists/i.test(error.message || ''))
          throw new ApiError(400, 'EMAIL_EXISTS', 'Este e-mail já tem cadastro.');
        if (code === 'weak_password') throw new ApiError(400, 'WEAK_PASSWORD', 'Senha fraca: use pelo menos 6 caracteres.');
        if (code === 'email_address_invalid' || code === 'validation_failed') throw new ApiError(400, 'INVALID_EMAIL', 'E-mail inválido.');
        if (isRate(error)) throw tooMany();
        check(error, 'createUser');
      }
      return { uid: data.user.id, email: data.user.email || email };
    },
    async deleteUser(uid) {
      const { error } = await admin.auth.admin.deleteUser(uid);
      check(error, 'deleteUser');
    },
    async signIn(email, password) {
      const throwaway = createClient(url, key, OPTS); // descartável, por requisição
      const { data, error } = await throwaway.auth.signInWithPassword({ email, password });
      if (error) {
        if (isRate(error)) throw tooMany();
        const code = String(error.code || '');
        if (code === 'invalid_credentials' || code === 'email_not_confirmed' || error.status === 400 || error.status === 401 || error.status === 422)
          throw new ApiError(400, 'INVALID_LOGIN_CREDENTIALS', 'E-mail ou senha incorretos.');
        check(error, 'signIn');
      }
      // Não usamos a sessão do Supabase (temos a nossa): encerra só esta, sem afetar outras.
      await throwaway.auth.signOut({ scope: 'local' }).catch(() => {});
      return { uid: data.user.id, email: data.user.email || email };
    },
  };
}
