# Especificação do backend — Jorge Heleno · Fichas Técnicas

Fonte da verdade para quem constrói, revisa e mantém o backend.
Derivada da leitura completa de `public/index.html` (o frontend **não deve ser alterado**).

## 1. Como o frontend fala com o servidor

O `index.html` carrega `<script src="config.js">` e lê `window.JH_CFG`. Quando
`JH_CFG.api` existe, ele entra no "modo servidor":

```js
// trecho do frontend (não editar)
const srvj = async (op, body) => {
  const r = await fetch(CFG.api, { method: 'POST',
    headers: {'Content-Type':'application/json', ...(SV&&SV.tok ? {Authorization:'Bearer '+SV.tok} : {})},
    body: JSON.stringify({ op, ...body }) });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((j&&j.error)||String(r.status));
    e.code = (j&&j.code) || (r.status===401||r.status===403 ? 'permission-denied' : 'invalid_argument'); throw e }
  return j };
```

- Sessão guardada no navegador: `localStorage.jh_sv = {tok, uid, email}`. **Não há refresh token**:
  o `tok` precisa durar (sessão opaca de longa duração, ver §4).
- Ao abrir o app com usuário salvo, chama `me`; se falhar, mostra a tela de login.
- `JH_CFG.admins` define quem é administrador **na interface**; o servidor aplica a mesma
  lista (`ADMIN_EMAILS`) para **autorização**. Por isso `/config.js` é gerado pelo servidor a
  partir da variável de ambiente (uma só fonte da verdade).
- `JH_CFG.poll` (ms) = intervalo do polling de `ver` (padrão 5000).

### 1.1 Operações (corpo JSON `{op, ...}`)

| op | corpo | resposta 200 | quem |
|---|---|---|---|
| `register` | `{email, password}` | `{token, uid, email}` | público (exceto e-mails admin) |
| `login` | `{email, password}` | `{token, uid, email}` | público |
| `me` | – | `{uid, email, admin}` | autenticado |
| `ver` | – | `{v: string}` (muda a cada escrita em qualquer doc) | autenticado |
| `get` | `{path}` | `{value}` (doc: objeto ou `null`; coleção: objeto `{id: doc}` ou `{}`) | ver §3 |
| `set` | `{path, value}` | `{ok:true}` substitui o doc inteiro | ver §3 |
| `update` | `{path, value}` | `{ok:true}` merge raso (cria se não existir) | ver §3 |
| `del` | `{path}` | `{ok:true}` | ver §3 |
| `nota` | `{prompt, images:[{media_type, data(base64)}]}` | `{json: <objeto parseado>}` | autenticado |

Erros: status HTTP adequado + `{error: "mensagem", code: "CODIGO"}`.

Códigos que o frontend reconhece no login/cadastro (regex em `fbLogin`):
- `EMAIL_EXISTS` → "Este e-mail já tem cadastro."
- `INVALID_LOGIN_CREDENTIALS` → "E-mail ou senha incorretos."
- `WEAK_PASSWORD` → "Senha fraca: use pelo menos 6 caracteres."
- `TOO_MANY_ATTEMPTS_TRY_LATER` → "Muitas tentativas."
- 401 genérico: `code: "unauthenticated"`; 403: `code: "permission-denied"`.

O frontend já recusa cadastro de e-mails admin e senhas < 6. O servidor **repete** essas regras.

### 1.2 Caminhos (`path`)

Regex obrigatória: `^(master|shared|clients|users)(/[A-Za-z0-9_-]{1,64})?$`.
Sem barra = coleção; com barra = documento.

Formato dos documentos (gravados pelo frontend):
- `master/<wsId>`: `{data: "<JSON do cardápio>", cid, by, t, name}` ou lápide `{del:true, cid, by, t}`.
  `wsId` é `main` ou um id aleatório de 7 caracteres. Cardápio mestre, compartilhado entre admins.
- `shared/<wsId>`: `{name, owner (e-mail), to: [e-mails ou "todos"], data: "<JSON>", t}`.
- `clients/<uid>`: `{email, prices: {insumo: {p, t}}, log: [...até 80 itens], t}` — `uid` = id do usuário Supabase.
- `users/<uid>_<wsId>`: cardápio próprio de um usuário (não admin): `{data: "<JSON do cardápio>", name, cid, by, t, email}`
  ou lápide `{del:true, cid, by, t, email}`. No banco fica na coleção `clients` (o `_` no id o separa
  dos docs de atividade), por isso não exige migration nova.

## 2. Arquitetura

```
Navegador (public/index.html, intocado)
   │  GET /config.js  → rewrite → api/config.js  (gera window.JH_CFG a partir do env)
   │  POST /api/jh    → api/jh.js → lib/handler.js (regras) → lib/supabase.js (Postgres + Auth)
   │                                               └→ lib/nota.js (Claude API, leitura de nota)
Supabase: Auth (e-mail/senha) + Postgres (tabelas jh_*; RLS ligada, sem policies;
          só a chave secreta do servidor acessa)
```

Arquivos:

| Arquivo | Dono | Conteúdo |
|---|---|---|
| `supabase/migrations/0001_init.sql` | Construtor A | schema, trigger de versão, funções, RLS |
| `supabase/verify.sql` | Construtor A | consultas de conferência pós-instalação |
| `test/sql/` | Construtor A | stub de `auth.users` + script que testa a migration em Postgres local |
| `api/jh.js`, `api/config.js` | Construtor B | funções Vercel (ESM, Node 22) |
| `lib/handler.js` | Construtor B | `createHandler({store, auth, nota, env})` — lógica pura, testável |
| `lib/supabase.js` | Construtor B | adaptadores reais `store`/`auth` |
| `lib/nota.js` | Construtor B | chamada ao Claude |
| `test/*.test.js`, `test/fakes.js` | Construtor B | testes `node --test` com adaptadores em memória |
| `package.json`, `vercel.json`, `.env.example`, `.gitignore` | Construtor B | |
| `test/e2e/` | Revisor | servidor local + Playwright usando o frontend real |
| `docs/REVISAO.md` | Revisor | |
| `docs/REVISAO-DO-REVISOR.md` | Meta-revisor | |
| `docs/PASSO-A-PASSO.md`, `README.md` | Coordenador | |

## 3. Regras de autorização

`admin` = e-mail da sessão ∈ `ADMIN_EMAILS` (minúsculas, separados por vírgula).

| path | get | set / update | del |
|---|---|---|---|
| `master` (coleção) | admin | – (400) | – (400) |
| `master/<id>` | admin | admin | admin |
| `shared` (coleção) | admin: todos; cliente: só docs com `to` contendo seu e-mail ou `"todos"` | – (400) | – (400) |
| `shared/<id>` | admin; cliente só se visível (senão `{value:null}`) | admin. No `set`, o servidor força `owner` = e-mail da sessão | admin |
| `clients` (coleção) | admin | – (400) | – (400) |
| `clients/<id>` | admin ou `id == uid` | só `id == uid`; servidor força `email` = e-mail da sessão | admin ou `id == uid` |
| `users` (coleção) | admin: todos; usuário: só os seus (`<uid>_*`) | – (400) | – (400) |
| `users/<uid>_<ws>` | admin ou dono | admin ou dono, só `set` (`update` → 400); `email` = e-mail do dono | admin ou dono |

Outras regras:
- **Cardápios dos usuários** (`users/`): cada usuário vê e edita só os seus; os admins veem e editam os de
  todos (no seletor aparecem como "👤 e-mail · nome"). Como o admin abre um cardápio escrito por outra
  pessoa e o frontend interpola ids e números sem escape, o servidor reconstrói o cardápio só com os
  campos conhecidos (`sanitizeWorkspace`): ids `[A-Za-z0-9_-]`, números finitos, textos, unidades
  `kg|l|un`; o resto é descartado. A coleção `clients` devolvida ao admin não inclui esses docs.
- `value` de `set`/`update` precisa ser objeto JSON (não array/null). Tamanho máx. 2 MB serializado.
- Comparação de e-mail sempre em minúsculas e sem espaços.
- `set` em coleção, `update` em coleção, `del` em coleção → 400.
- **Saneamento de `clients/<id>.log`** (achado R1 da revisão — o frontend interpola `x.nw` sem escape
  no painel do admin): cada item fica só com `k,f,d,w,wn` (strings ≤ 200) e `old,nw,t` (números
  finitos, senão 0); não-objetos são descartados; mantêm-se os 80 últimos. Itens com `k == "__proto__"`
  são descartados (poluição de protótipo no "Adotar no mestre" — revisão do revisor, N1).
- **Formato de `clients/<id>`** (revisão do revisor, N2): o servidor grava só `{email, prices, log, t}`;
  `prices` vira `{insumo: {p, t}}` numérico (até 2000 insumos, nome ≤ 200, sem `__proto__`); o doc
  saneado não pode passar de 256 KB (→ 413 `too-large`). Motivo: o admin baixa a coleção inteira a
  cada mudança e a resposta da Vercel tem teto de 4,5 MB.
- **Privacidade de `shared.to`** (R2): para clientes, `to` volta reduzido a `"todos"` e/ou o próprio e-mail.
- **Cadastro** (R3): só e-mails ASCII; se o e-mail normalizado pelo Supabase for de admin, recusa
  **e apaga a conta recém-criada** (`auth.admin.deleteUser`), senão ela daria login de admin (N3).

## 4. Autenticação e sessão

- `register`: se `ALLOW_SIGNUP=false` → 403 `signup-disabled`. E-mail admin → 400 `EMAIL_EXISTS`
  (admins são criados pelo painel do Supabase; impede alguém de "tomar" um e-mail admin).
  Senha < 6 → 400 `WEAK_PASSWORD`. Cria usuário via `auth.admin.createUser({email, password,
  email_confirm: true})`; conflito → `EMAIL_EXISTS`. Em seguida cria a sessão.
- `login`: valida com `signInWithPassword` **em um cliente Supabase descartável, criado por
  requisição** (`persistSession:false, autoRefreshToken:false`). ⚠️ Nunca no cliente com a chave
  secreta: o supabase-js passa a usar o JWT do usuário nas consultas seguintes e a RLS bloqueia tudo.
  Erros: credenciais inválidas / e-mail não confirmado → `INVALID_LOGIN_CREDENTIALS`;
  429 → `TOO_MANY_ATTEMPTS_TRY_LATER`.
- Sessão: token aleatório de 32 bytes (base64url) devolvido ao cliente; no banco guarda-se só
  `sha256(token)` em `jh_sessions` com `expires_at = now() + SESSION_DAYS` (padrão 30).
  Renovação deslizante: se `last_used_at` tiver mais de 1 dia, atualiza `last_used_at` e
  `expires_at`. Sessões expiradas são apagadas oportunisticamente no login.
- Toda op (exceto `register`/`login`) exige `Authorization: Bearer <token>` válido → senão 401.

## 5. Banco (Construtor A)

```sql
jh_docs(col text check in ('master','shared','clients'), id text check regex,
        value jsonb not null, owner_id uuid null references auth.users on delete set null,
        updated_at timestamptz default now(), primary key(col,id))
jh_sessions(token_hash text pk, user_id uuid not null references auth.users on delete cascade,
            email text not null, created_at, expires_at not null, last_used_at)
jh_meta(k text pk, v bigint not null default 0)   -- linha 'version'
```

- Trigger `AFTER INSERT OR UPDATE OR DELETE ... FOR EACH STATEMENT` em `jh_docs` incrementa
  `jh_meta('version')`.
- Função `jh_merge_doc(p_col text, p_id text, p_patch jsonb, p_owner uuid) returns void`:
  upsert com merge raso atômico (`value = jh_docs.value || p_patch`).
- Função `jh_version() returns bigint`.
- Índice GIN em `value->'to'` opcional (poucos docs; não é necessário).
- RLS habilitada nas 3 tabelas, **sem policies**; `revoke all` de `anon` e `authenticated`
  (inclusive nas funções). Funções com `set search_path = public`.
- Migration idempotente (`if not exists`, `create or replace`, `on conflict do nothing`).

## 6. Nota fiscal (Claude)

- `ANTHROPIC_API_KEY` ausente → 503 `{code:'unavailable'}` (o frontend mostra "lance manualmente").
- Limites: até 4 imagens; `media_type` ∈ image/jpeg|png|webp|gif; cada `data` ≤ 5 MB base64;
  `prompt` string ≤ 60 000 caracteres (texto do PDF da nota + lista de insumos).
- SDK oficial `@anthropic-ai/sdk`, modelo `process.env.ANTHROPIC_MODEL || 'claude-opus-5-5'`,
  `client.beta.messages.create({ model, max_tokens: 16000, betas:['server-side-fallback-2026-07-01'],
  fallbacks:'default', output_config:{effort:'medium'}, messages:[{role:'user', content:[...imagens,
  {type:'text', text: prompt}]}] })`. Não enviar `thinking` nem `temperature`.
- Se `stop_reason === 'refusal'` → 502 com mensagem. Juntar blocos `type==='text'`, remover cercas
  ```` ``` ````, extrair do primeiro `{` ao último `}` e `JSON.parse`. Falha → 502 `bad_ai_output`.
- `vercel.json`: `maxDuration` 60 s para `api/jh.js`.

## 7. Variáveis de ambiente

| Nome | Obrigatória | Exemplo |
|---|---|---|
| `SUPABASE_URL` | sim | `https://xxxx.supabase.co` |
| `SUPABASE_SECRET_KEY` | sim | chave `sb_secret_...` (ou a antiga `service_role`) |
| `ADMIN_EMAILS` | sim | `luiscastellar.lc@outlook.com,jorginhocenchef@gmail.com` |
| `ANTHROPIC_API_KEY` | não (sem ela a leitura de nota fica desativada) | `sk-ant-...` |
| `ANTHROPIC_MODEL` | não | `claude-opus-5-5` |
| `ALLOW_SIGNUP` | não (padrão `true`) | `true` / `false` |
| `SESSION_DAYS` | não (padrão 30) | `30` |
| `POLL_MS` | não (padrão 5000) | `5000` |

## 8. Pontos de atenção conhecidos

- `localStorage` é por domínio: dados salvos só no aparelho na versão antiga não aparecem no
  novo domínio. Migração: na versão antiga, admin → Compartilhamentos → **Código**; na nova,
  **Importar código**.
- O botão "Sair" do frontend não chama o servidor; o token expira sozinho (`SESSION_DAYS`).
- Não existe "esqueci a senha" na interface: redefinição pelo painel do Supabase.
- O polling de `ver` é global (qualquer escrita faz todos recarregarem as coleções que assinam). Ok
  para o volume de um restaurante.
