# Revisão do revisor — backend Jorge Heleno

Auditoria do commit `edd6746` (relatório `docs/REVISAO.md`, achados R1–R11) contra o código atual,
o frontend real (`public/index.html`, JS nas linhas 176–679), o código-fonte de
`node_modules/@supabase` (2.120.0) e `node_modules/@anthropic-ai/sdk` (1.17.0), a migration e o
passo a passo. `public/index.html` **não** foi alterado. Nada foi commitado.

## Resultado dos testes (depois das correções desta auditoria)

| Conjunto | Comando | Resultado |
|---|---|---|
| Unitários | `npm test` | **37/37** passando (eram 35; +2 testes novos) |
| Banco (Postgres 16 local) | `bash test/sql/run.sh` | **TODOS OS TESTES PASSARAM** |
| Ponta a ponta (frontend real + Chromium) | `npm run test:e2e` | **E2E OK** |

## Veredito por achado do revisor

| Achado | Veredito | Comentário |
|---|---|---|
| R1 XSS via `clients/<uid>.log` | **Confirmado; correção correta, mas incompleta** | Ver abaixo e N1/N2. |
| R2 `shared.to` expõe e-mails | **Confirmado; correção correta** | Não quebra `chk()`, `rcv`, `startClient`. |
| R3 e-mail não-ASCII | **Plausível; correção incompleta** | A recusa pós-`createUser` deixava a conta criada (N3). |
| R4 rate limit por IP | **Plausível (não verificável sem projeto real)**; pendência coberta no passo a passo | — |
| R5 `nota` como proxy | **Confirmado**; pendência coberta no passo a passo | — |
| R6 signup público do Supabase | **Confirmado**; coberto no passo 1.3 | Ver também N4 (mesma classe de risco por outro caminho). |
| R7 fotos > 4,5 MB | **Confirmado** (`shrink` devolve o arquivo original no `catch`) | Faltava instrução ao usuário: acrescentada. Nuance: HEIC abaixo de 4,5 MB chega com `media_type: image/heic` e recebe 400 do servidor — mesmo efeito (lançar manualmente). |
| R8 `max_rows` 1000 | **Confirmado**, irrelevante no volume esperado | — |
| R9 sessões sobrevivem à troca de senha | **Confirmado**; procedimento no passo a passo | Banir **impede** novos logins (`user_banned` → `INVALID_LOGIN_CREDENTIALS`), só não derruba sessões abertas. |
| R10 normalização de e-mail | **Confirmado** (`cred()` faz `trim().toLowerCase()`) | Sem ação. |
| R11 mensagens do frontend | **Confirmado** (regex de `fbLogin`) | Sem ação. |

### R1 em detalhe

Todos os pontos em que o painel do admin interpola dados de cliente foram conferidos:

- `act()`: `esc(x.k)`, `esc(x.e)`, `esc(x.wn)`, `esc(x.f)`, `fmt(x.old)`, `fmt(x.nw)`,
  `new Date(x.t)` e `data-adopt="${esc(x.w)}|${esc(x.k)}|${x.nw}"`. Só `x.nw` ia cru — agora é sempre
  número finito. `esc` não escapa `'`, mas todos os atributos usam aspas duplas. `x.t` absurdo
  (ex.: `1e300`) vira "Invalid Date" sem lançar exceção (testado no Node). `x.e` não pode mais ser
  sobrescrito (o item não carrega `e`) e `c.email` é forçado pelo servidor.
- `nlist()` só mostra o `CL` do próprio usuário (admin: o seu; cliente: o seu) — no máximo self-XSS.
- `prices`: lido **só pelo próprio cliente** (`startClient` → `CP` → `ovl`); o admin não o usa
  (`act()` só lê `c.email` e `c.log`). Não era vetor entre usuários; mesmo assim passou a ser saneado (N2).
- Outros documentos que um cliente consegue gravar: **nenhum** (`master`/`shared` só admin;
  `clients/<outro>` → 403). Conferido nos testes de autorização.
- Fluxo legítimo de `applyNota` (`{k,old,nw,f,d,t,w,wn}` + `{email,prices,log,t}`) passa intacto —
  confirmado pelo e2e (lançamento manual aparece na "Atividade ao vivo" com "Adotar no mestre").

Faltava: `k == "__proto__"` (N1) e o resto do documento sem formato/limite (N2).

### R2 em detalhe

Cliente recebe `to` filtrado e **normalizado**. O frontend compara `t==='todos'||t===email`, onde
`email` é o digitado com `trim().toLowerCase()`; para e-mails válidos é igual a `normEmail` do
servidor (diferença só com espaço interno — R10). `owner` continua presente (usado por `chk()` e pelo
rótulo de `rcv`). A normalização até **melhora** um caso: se o admin digitar `Todos` em
Compartilhamentos, antes o servidor considerava visível mas o frontend descartava (`'Todos'!=='todos'`).
Admin continua vendo `to` completo (`draw()`/`wr()` precisam dele).

### R3 em detalhe

A restrição ASCII fecha o caso descrito (para ASCII, `strings.ToLower` do Go e `toLowerCase` do JS
coincidem), então a checagem pós-`createUser` é, na prática, inalcançável. Mas, se algum dia
disparasse, o usuário **ficava criado no Supabase com o e-mail do admin e a senha escolhida pelo
atacante**, e o `login` (que não tem essa checagem — nem pode ter, o admin legítimo também entra por
ele) abriria sessão de admin. A recusa sem apagar não protegia nada. Corrigido em N3.

## Novos achados

### N1 — Poluição de protótipo no painel do admin via `log[].k = "__proto__"` — Baixa — CORRIGIDO
- **Evidência.** Em `act()`, `w.ing[x.k]` com `k="__proto__"` devolve `Object.prototype` (truthy,
  sem `.src`), então aparece o botão "Adotar no mestre"; ao clicar, `w.ing[k].p=+v` grava `p` em
  `Object.prototype` e todo objeto passa a ter `.p` (custos errados em insumos sem preço próprio até
  recarregar). Reproduzido no Node com o mesmo código. O saneamento do revisor mantinha `k` intacto.
- **Correção.** `sanitizeClientLog` descarta itens com `k === '__proto__'`; `sanitizePrices` idem.

### N2 — Documento de cliente sem formato nem teto próprio: DoS da "Atividade ao vivo" — Média — CORRIGIDO
- **Evidência.** O cliente podia gravar em `clients/<uid>` quaisquer chaves até 2 MB. O admin baixa a
  coleção `clients` inteira a cada mudança de versão (`srvSub` + polling), e a resposta de função da
  Vercel tem teto de 4,5 MB: três cadastros (o cadastro é aberto por padrão) com 2 MB cada derrubariam
  o `get clients` do admin (e gastariam banda a cada segundo de polling).
- **Correção.** `lib/handler.js` → `sanitizeClientDoc`: em `set`/`update` de `clients/<uid>`, grava
  só `{email, prices, log, t}`; `prices` vira `{insumo: {p, t}}` numérico (≤ 2000 insumos, nome ≤ 200);
  doc saneado > 256 KB → 413 `too-large`. O frontend só grava essas quatro chaves; uso real fica
  ~10× abaixo do teto.
- **Teste.** “clients: só {email, prices, log, t}; prices saneado; "__proto__" descartado; teto de 256 KB”.

### N3 — Conta com e-mail de admin criada pelo cadastro ficava órfã e utilizável — Média (condicional) — CORRIGIDO
- **Correção.** `register` chama `auth.deleteUser(uid)` antes de responder `EMAIL_EXISTS`; se apagar
  falhar, registra `[jh] ALERTA: ...` no log da Vercel (e continua sem abrir sessão).
  `lib/supabase.js` ganhou `deleteUser` (`admin.auth.admin.deleteUser(id)`, conferido em
  `auth-js/dist/main/GoTrueAdminApi.js`: valida UUID, devolve `{data, error}`); `test/fakes.js` idem.
- **Teste.** “cadastro: conta criada com e-mail admin é apagada (não pode virar login de admin)”.

### N4 — Novo admin: e-mail “reservado” antes por um cliente vira admin com a senha do cliente — Média — DOCUMENTADO
- **Evidência.** A autorização é só “e-mail ∈ `ADMIN_EMAILS`”. Se alguém se cadastrar pelo app com o
  e-mail de um futuro admin (ainda fora da lista) e depois o dono adicionar esse e-mail em
  `ADMIN_EMAILS`, quem se cadastrou entra como admin com a própria senha. O código não tem como
  distinguir (seria preciso marcar admins no Supabase, p.ex. `app_metadata`).
- **Ação.** Passo a passo, linha “Novo administrador”: conferir/apagar conta preexistente antes de
  incluir o e-mail na lista.

### N5 — Passo a passo apontava para `test/e2e/README.md`, que não existe — Baixa — CORRIGIDO
- Substituído pelo comando (`NODE_PATH="$(npm root -g)" npm run test:e2e`: um `npm i -g playwright`
  sozinho não torna `require('playwright')` resolvível; aqui funciona porque `NODE_PATH` já aponta
  para os módulos globais).

### N6 — Imprecisão no relatório sobre chaves `sb_secret_` — Info
- O revisor diz que a chave nova é “enviada em `apikey`”. No supabase-js 2.120.0 ela vai em `apikey`
  **e** em `Authorization: Bearer` (o cliente de Auth sempre põe `Bearer <chave>`; no PostgREST
  `_getAccessToken` cai na chave e `omitApiKeyAsBearer` não é usado). O gateway do Supabase aceita
  esse formato; sem efeito no código, e o passo 3.4 do passo a passo (login de admin + gravação)
  confirma no deploy real.

### N7 — Itens conferidos sem defeito (adicionais aos do revisor)
- **Sessão:** sem cookies (token em `Authorization`), logo sem CSRF; sem cabeçalhos CORS, então outra
  origem não consegue mandar `Authorization` (preflight falha). Token de 256 bits, só o sha256 no banco.
- **SDK Anthropic:** `timeout` explícito no cliente evita o `calculateNonstreamingTimeout` (que
  lançaria erro para `max_tokens` grande sem streaming); 16 000 tokens ficaria abaixo do limite de
  qualquer forma. `OverloadedError` herda de `InternalServerError`; ordem do mapeamento ok.
- **Supabase:** `createUser` devolve `{data:{user:null}, error}` em `AuthError`; `signInWithPassword`
  idem; usuário banido → erro 400 mapeado para credencial inválida.
- **Frontend × config:** `<script src="config.js">` + rewrite `/config.js`; `JH_CFG.admins` vazio é
  array (truthy), não cai na lista fixa do HTML.
- **Passo a passo × código:** variáveis `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ADMIN_EMAILS`,
  `ANTHROPIC_API_KEY`, `ALLOW_SIGNUP`, `SESSION_DAYS`, `POLL_MS` (≥ 1000), `ANTHROPIC_MODEL` batem
  com `api/jh.js`, `api/config.js` e `lib/`. Arquivos SQL (`supabase/migrations/0001_init.sql`,
  `supabase/verify.sql`) existem com esses nomes. Cadastro: contas criadas confirmadas
  (`email_confirm: true`), e-mail admin recusado, `ALLOW_SIGNUP=false` → 403. Pendências R4 (Rate
  Limits), R5 (teto na Anthropic + `ALLOW_SIGNUP=false`), R6 (passo 1.3.2, admins em 1.4 antes do
  deploy), R7 (linha nova “Foto da nota não é lida”), R9 (“Expulsar alguém”) cobertas; R8 dispensa
  instrução.

## Correções feitas

- `lib/handler.js` — N1 (`badKey`), N2 (`sanitizePrices`, `sanitizeClientDoc`, `CLIENT_DOC_MAX_BYTES`
  256 KB, `CLIENT_PRICES_MAX` 2000), N3 (`auth.deleteUser` na recusa pós-`createUser`); interface
  `deleteUser` documentada no topo.
- `lib/supabase.js` — `deleteUser(uid)`.
- `test/fakes.js` — `deleteUser(uid)`.
- `test/handler.test.js` — 2 testes novos (N2/N1 e N3).
- `docs/ESPECIFICACAO.md` — §3 “Outras regras”: formato de `clients/<id>`, `__proto__`, apagar conta na recusa.
- `docs/PASSO-A-PASSO.md` — N4 (novo admin), expulsar (tirar dos compartilhamentos / `ALLOW_SIGNUP`),
  R7 (fotos), `ALERTA` nos logs, N5 (comando do e2e).

## Riscos residuais aceitos

1. **Admin confia em admin.** Qualquer admin grava `master`/`shared` com `data` livre; o frontend
   interpola vários campos do cardápio sem `esc` (ex.: `data-id="${d.id}"`, `value="${q}"`,
   `<option value="${w.id}">`), então um admin (ou quem roubar a sessão de um) pode executar script no
   navegador de clientes e de outros admins. Aceito: admins são de confiança e corrigir exigiria
   alterar o frontend ou validar o JSON do cardápio inteiro no servidor.
2. **Self-XSS do cliente** via `prices`/`log` do próprio doc ou `localStorage`: só afeta o próprio usuário.
3. **Volume:** com teto de 256 KB por doc, ~18 contas maliciosas ainda estourariam os 4,5 MB do
   `get clients` do admin; um cliente também pode empurrar 80 itens com `t` no futuro para o topo da
   “Atividade ao vivo”. Mitigação operacional: `ALLOW_SIGNUP=false` depois do cadastro dos clientes;
   apagar o doc/usuário abusivo.
4. **"Adotar no mestre"** aceita qualquer número finito enviado pelo cliente (inclusive negativo);
   exige clique do admin, que vê o valor antes.
5. **R4, R5, R6, R8, R9** — como no relatório do revisor, dependem de configuração/decisão de produto;
   instruções no passo a passo. **N4** idem.
6. **Sem `X-Frame-Options`/CSP** em `vercel.json`: clickjacking teórico de “Adotar no mestre”. Não
   adicionado para não interferir com usos embutidos; recomendável `Content-Security-Policy:
   frame-ancestors 'self'` se o app nunca for exibido em iframe.
7. **Não testado contra Supabase/Vercel/Anthropic reais:** comportamento do gateway com `sb_secret_`
   como Bearer, rate limit por IP, "Allow new users to sign up" desligado não afetando
   `auth.admin.createUser`. O passo 3.4 do passo a passo serve de verificação no deploy.
