# Revisão do backend — Jorge Heleno · Fichas Técnicas

Revisor: confronto de `docs/ESPECIFICACAO.md`, `api/`, `lib/`, `supabase/`, `test/`, `vercel.json`,
`package.json` com o que `public/index.html` (linhas 176–679) realmente envia e espera.
`public/index.html` não foi alterado.

## Resultado

| Verificação | Comando | Resultado |
|---|---|---|
| Unitários (handler, http, nota) | `npm test` | 35/35 passando (eram 32; +3 testes desta revisão) |
| Banco (Postgres 16 local, migration 2×, verify.sql, tests.sql) | `bash test/sql/run.sh` | TODOS OS TESTES PASSARAM |
| Ponta a ponta (frontend real + Chromium) | `npm run test:e2e` (= `node test/e2e/run.cjs`) | E2E OK |

### Como rodar o e2e

```bash
npm run test:e2e            # ou: node test/e2e/run.cjs
HEADED=1 E2E_SLOWMO=200 node test/e2e/run.cjs   # com o navegador visível
node test/e2e/server.js     # só o servidor, em http://127.0.0.1:8787 (admin@jh.test / admin123)
```

Requer o Playwright + Chromium **instalados globalmente** (`require('playwright')` resolvível; neste
ambiente vem de `/opt/node-tools`). O Playwright **não** é dependência do projeto (não entra no
deploy da Vercel). Em outra máquina: `npm i -g playwright && npx playwright install chromium`.

Arquivos: `test/e2e/server.js` (ESM: serve `public/`, `/config.js` via `configScript(env)` e
`/api/jh` via `createHandler` + `toNodeHandler` com `createFakeDeps`) e `test/e2e/run.cjs` (roteiro).
Roteiro: admin entra → edita preço de um insumo (confere `master/main` gravado) → compartilha
`main` com o e-mail do cliente (confere `shared/main` com `owner` forçado) → cliente se cadastra e vê
o cardápio com o preço editado → recarrega e continua logado (`me`) → lança nota manual (“+ Linha
manual” → “Aplicar preços”; confere `clients/<uid>`) → admin vê o lançamento em “Atividade ao vivo”
(polling `ver` de 1 s). Extras: item de `log` malicioso enviado direto à API não executa script no
painel do admin; nenhuma chamada `/api/jh` com status ≥ 400 nem exceção de página no fluxo normal.

## Achados

Gravidade: **Crítica** (comprometimento direto) · **Alta** · **Média** · **Baixa** · **Info**.

### R1 — XSS armazenado de cliente para admin via `clients/<uid>.log` — Alta — CORRIGIDO

- **Evidência.** `act()` no frontend (index.html, função `act`) monta HTML com
  `` `<button ... data-adopt="${esc(x.w)}|${esc(x.k)}|${x.nw}">` `` — `x.nw` **sem `esc`**. `x` vem de
  `clients/<uid>.log`, que o próprio cliente grava (`set`/`update`) com conteúdo livre. Um cliente
  cadastrado envia `log:[{k:"<insumo existente>", w:"main", nw:'1"><img src=x onerror=...>'}]` e o
  script roda no navegador do admin ao abrir/atualizar “Atividade ao vivo” — onde `localStorage.jh_sv`
  guarda o token de sessão do admin (30 dias, sem refresh): tomada da conta de admin. Reproduzido no
  e2e (passo 7): sem a correção, `window.__xss` vira 1.
  Mesmo vetor permite **falsificar o remetente**: `Object.assign({e: c.email||id}, x)` deixa um campo
  `e` do item sobrescrever o e-mail exibido.
- **Correção.** `lib/handler.js` → `sanitizeClientLog()`: em `set`/`update` de `clients/<uid>`, se
  houver `log`, cada item vira só `{k,f,d,w,wn}` (strings ≤ 200) + `{old,nw,t}` (números finitos;
  senão 0); itens não-objeto são descartados; mantém os últimos 80 (limite do frontend). O formato que
  o frontend grava (`applyNota`) passa intacto.
- **Testes.** `test/handler.test.js` “clients: log saneado…”; e2e passo 7.
- **Especificação.** §1.2/§3 não mencionam a normalização; sugerido acrescentar.

### R2 — Cliente via `get shared` vê e-mails de todos os outros destinatários — Média — CORRIGIDO

- **Evidência.** O doc `shared/<id>` tem `to: [e-mails]`; a regra da §3 devolve o doc inteiro ao
  cliente visível, expondo a lista de clientes do restaurante (dado pessoal) a cada cliente.
  O frontend do cliente só usa `to` para `(x.d.to||[]).some(t=>t==='todos'||t===email)`.
- **Correção.** Para não-admin, `to` volta reduzido às entradas que o incluem (`'todos'` e/ou o
  próprio e-mail), **normalizadas** (o frontend compara com `===`). Admin continua vendo tudo.
- **Testes.** “shared: cliente não vê os e-mails dos outros destinatários”. e2e passa.
- **Especificação.** §3 (linha `shared/<id>`) deveria dizer isso.

### R3 — Cadastro com e-mail não-ASCII pode colidir com e-mail admin no Supabase — Média — CORRIGIDO

- **Evidência.** O servidor compara com `ADMIN_EMAILS` após `toLowerCase()` do JS, mas o Supabase Auth
  (Go) normaliza com `strings.ToLower`, que trata alguns caracteres diferente (ex.: `İ` U+0130 → `i`
  em Go, `i̇` em JS). Se o admin ainda não tiver conta criada no painel, `admİn@...` passaria pela
  checagem e poderia ser gravado como `admin@...` → sessão de admin. (Comportamento do Go conhecido;
  o caminho exato no Supabase Auth não foi testado contra um projeto real.)
- **Correção.** `register` aceita só e-mail ASCII imprimível (`INVALID_EMAIL`, que o frontend já
  mapeia), e após `createUser` recusa (`EMAIL_EXISTS`, sem abrir sessão) se o e-mail **devolvido pelo
  Supabase** for de admin.
- **Teste.** “cadastro: e-mail não-ASCII recusado; e-mail admin devolvido pelo auth não abre sessão”.

### R4 — Rate limit de login do Supabase é por IP, e todo login vem do IP da Vercel — Média — PENDENTE

- **Evidência.** `signInWithPassword` é chamado pelo servidor; o Supabase Auth limita sign-in por IP
  de origem, que passa a ser o da função. Efeitos: (a) sem limite por atacante — força bruta é limitada
  só pelo teto global; (b) um atacante esgota o teto e todos recebem `TOO_MANY_ATTEMPTS_TRY_LATER`.
  O app não tem limitação própria.
- **Recomendação.** Conferir/ajustar em Supabase → Authentication → Rate Limits; se necessário, limitar
  tentativas por e-mail em tabela própria. Não corrigido: exige decisão de produto e teste no Supabase real.

### R5 — `nota` é um proxy do Claude para qualquer usuário cadastrado — Média — PENDENTE

- **Evidência.** Com `ALLOW_SIGNUP=true`, qualquer pessoa se cadastra e pode chamar `op:'nota'` com
  `prompt` livre (≤ 20 000 caracteres) e até 4 imagens, à custa da `ANTHROPIC_API_KEY`. Não há limite
  por usuário.
- **Recomendação.** Definir limite de gasto no console da Anthropic; desligar `ALLOW_SIGNUP` depois que
  os clientes se cadastrarem; se preciso, cota diária por usuário (tabela). Não corrigido (decisão de produto).

### R6 — Signup público do próprio Supabase pode criar o e-mail de um admin — Média — PENDENTE (configuração)

- **Evidência.** O servidor bloqueia cadastro de e-mail admin, mas o endpoint `/auth/v1/signup` do
  projeto Supabase continua aberto por padrão. Quem souber a URL do projeto e a chave publicável pode
  registrar um e-mail de admin ainda não criado (com “Confirm email” desligado, entra direto).
- **Recomendação (para o PASSO-A-PASSO).** Criar as contas dos admins **antes** do deploy e desligar
  Authentication → Sign In / Providers → “Allow new users to sign up”. `auth.admin.createUser` (usado
  pelo `register`) e `signInWithPassword` continuam funcionando com o signup público desligado.

### R7 — Fotos que o navegador não consegue reduzir estouram o limite de 4,5 MB da Vercel — Baixa — PENDENTE

- **Evidência.** O frontend reduz as fotos para 1600 px/JPEG 0,82 (`shrink`), mas se
  `createImageBitmap` falhar (ex.: HEIC) envia o arquivo original. 4 fotos grandes > 4,5 MB → a
  Vercel responde 413 (corpo não-JSON) antes da função; o frontend mostra
  “Não consegui ler a nota (invalid_argument)”. O limite do servidor de 5 MB por imagem nunca é
  alcançado na Vercel. Não há correção no servidor sem alterar o frontend; o usuário pode lançar manualmente.

### R8 — `listDocs` sujeito ao `max_rows` do PostgREST (1000) — Baixa — PENDENTE

- **Evidência.** `select('id,value').eq('col', col)` sem paginação; acima de 1000 clientes a aba
  “Atividade ao vivo” ficaria incompleta sem aviso. Irrelevante para o volume de um restaurante.

### R9 — Sessões do app sobrevivem à troca de senha/bloqueio no Supabase — Baixa — PENDENTE

- **Evidência.** O token opaco vale até `SESSION_DAYS`; trocar a senha ou banir o usuário no painel não
  invalida `jh_sessions` (só apagar o usuário, via `on delete cascade`). “Sair” do frontend não chama o
  servidor (§8). **Procedimento:** para cortar acesso, apagar as linhas de `jh_sessions` do usuário
  (`delete from jh_sessions where email = '...'`) ou o usuário.

### R10 — Normalização de e-mail diferente entre frontend e servidor — Info

- O frontend faz `trim().toLowerCase()`; o servidor também remove espaços internos. Só afeta e-mails
  inválidos com espaço no meio (o cadastro gravaria a versão sem espaço e o frontend seguiria usando a
  com espaço). Sem ação.

### R11 — Mensagens de alguns códigos no frontend — Info

- `signup-disabled` aparece como “Não foi possível conectar (signup-disabled).”; `unavailable` da nota
  como “Não consegui ler a nota (unavailable)… lance manualmente.”; `INVALID_EMAIL` no cadastro como
  “E-mail ou senha incorretos.”. Comportamento do frontend (não alterável); aceitável.

## Itens conferidos sem defeito

- **Autorização (§3):** cliente lendo `master` → 403; cliente escrevendo/lendo `clients/<outro>` → 403;
  admin não escreve em `clients/<outro>`; coleções em `set/update/del` → 400; `owner` forçado no `set`
  de `shared`; `email` forçado em `clients`; sessão expirada → 401 e apagada; token só como sha256;
  renovação deslizante; e-mail admin no `register` → `EMAIL_EXISTS`; `ALLOW_SIGNUP=false` → 403.
- **Injeção:** `path` validado por regex ancorada (sem `m`, `$` não aceita `\n`); valores vão ao
  PostgREST pelo query builder (parametrizado); nenhum SQL montado com texto do usuário.
- **Vazamento:** `/config.js` expõe só `{api, admins, poll}`; erros não-`ApiError` viram 500 `internal`
  genérico (detalhe só no log); chave secreta só no servidor.
- **Formato vs. frontend:** `srvj`/`srvDb`/`srvSub`/`srvRestore`/`fbLogin` conferidos: `{token,uid,email}`,
  `{v: string}`, `{value}` (doc/null, coleção/objeto), `{ok:true}`, `{json}`, `{error, code}` e os
  códigos `EMAIL_EXISTS`/`INVALID_LOGIN_CREDENTIALS`/`WEAK_PASSWORD`/`TOO_MANY…` batem com as regexes.
- **supabase-js 2.120.0 (conferido no código em `node_modules/@supabase`):** códigos `email_exists`,
  `weak_password`, `invalid_credentials`, `email_not_confirmed`, `over_request_rate_limit` existem em
  `ErrorCode`; `auth.admin.createUser` devolve `{data:{user:null}, error}`; `signOut({scope:'local'})`
  remove a sessão local e revoga só o refresh token dessa sessão; o cliente admin nunca faz login, logo
  `_getAccessToken` cai na chave (sem JWT trocado); chaves `sb_secret_…` são reconhecidas
  (`isNewApiKey`) e enviadas em `apikey`; `upsert(..., {onConflict:'col,id'})`, `rpc` com parâmetros
  nomeados e `maybeSingle()` usados corretamente. `engines` do supabase-js: Node ≥ 22 (ok com `22.x`).
- **@anthropic-ai/sdk 1.17.0:** `beta.messages.create` aceita `betas` (inclui
  `server-side-fallback-2026-07-01`), `fallbacks: 'default'` (`BetaFallbacksParam`), `output_config.effort`;
  classes `APIConnectionTimeoutError`, `APIConnectionError`, `RateLimitError`, `AuthenticationError`,
  `PermissionDeniedError`, `BadRequestError`, `ContentTooLargeError`, `OverloadedError`, `APIError` existem.
  `timeout: 55 s`, `maxRetries: 0` dentro do `maxDuration: 60`.
- **Banco:** RLS ligada sem policies, `revoke` de `anon/authenticated/public` em tabelas e funções,
  `grant` explícito a `service_role` (útil nos projetos novos que não expõem tabelas por padrão),
  trigger de versão por statement, `jh_merge_doc` atômico, migration idempotente (aplicada 2× no teste).
- **Vercel:** `outputDirectory: public` sem build; `/config.js` → `/api/config` (não existe
  `public/config.js` que o sombreie); ESM (`"type":"module"`, imports com `.js`); `maxDuration` 60 em
  `api/jh.js`; JSON inválido no `req.body` da Vercel cai no `try` → 400; corpo > 4,5 MB barrado pela
  plataforma (ver R7). `master/main` do cardápio de exemplo tem ~17 KB (limite de doc: 2 MB).

## Arquivos alterados nesta revisão

- `lib/handler.js` — R1 (`sanitizeClientLog`), R2 (`forClient`), R3 (e-mail ASCII + checagem pós-`createUser`).
- `test/handler.test.js` — expectativa do teste `clients` ajustada (`log:[1]` → `[]`, item não-objeto
  descartado por R1) e 3 testes novos.
- `test/e2e/server.js`, `test/e2e/run.cjs` — novos.
- `package.json` — script `test:e2e` (sem novas dependências).
