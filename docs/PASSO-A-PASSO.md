# Passo a passo: colocar o Jorge Heleno no ar (Supabase + Vercel)

Tempo estimado: 30 a 40 minutos. Você precisa de contas gratuitas no **GitHub** (o código já
está no repositório `neyliane15/jorgeheleno`), no **Supabase** e na **Vercel**. Para a leitura
automática de nota fiscal, também de uma chave da **API da Anthropic** (opcional).

> Os nomes dos menus podem mudar um pouco com o tempo. Se algum botão não estiver exatamente
> onde está descrito, procure pelo nome equivalente na mesma tela.

---

## O que vai para cada lugar

| 🟢 SUPABASE (copiar e colar no SQL Editor) | 🔵 VERCEL (vai pelo GitHub; a Vercel publica sozinha) |
|---|---|
| `supabase/migrations/0001_init.sql`: cria tabelas, funções e segurança | `public/index.html`: o app |
| `supabase/verify.sql`: confere a instalação | `api/jh.js`, `api/config.js`: o servidor |
| No painel: criar os admins, copiar URL e Secret key | `lib/*.js`: regras, conexão com Supabase e com a IA |
| | `vercel.json`, `package.json`, `package-lock.json`: configuração |
| | No painel: Environment Variables (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ADMIN_EMAILS`, `ANTHROPIC_API_KEY`) |

O resto (`docs/`, `test/`, `.claude/agents/`) é documentação e testes: fica só no GitHub.

---

## Parte 1 — Supabase (banco de dados e login)

### 1.1 Criar o projeto
1. Entre em https://supabase.com e faça login.
2. Clique em **New project**.
3. Escolha a organização, dê um nome (ex.: `jorge-heleno`), crie uma **senha forte do banco**
   (guarde-a) e selecione a região **South America (São Paulo)**.
4. Clique em **Create new project** e aguarde 1–2 minutos.

### 1.2 Criar as tabelas
1. No menu lateral, abra **SQL Editor** → **New query**.
2. Abra no GitHub o arquivo `supabase/migrations/0001_init.sql`, copie **todo** o conteúdo e cole no editor.
3. Clique em **Run**. Deve aparecer "Success. No rows returned".
4. Para conferir: abra uma nova query, cole o conteúdo de `supabase/verify.sql` e clique em **Run**.
   Todas as linhas devem ter a coluna `ok` = `true`.

### 1.3 Ajustar o login
1. Menu **Authentication** → **Sign In / Providers** (ou **Providers**) → **Email**:
   - Deixe **Enable Email provider** ligado.
   - Não é preciso exigir confirmação de e-mail: o servidor já cria as contas confirmadas.
2. (**Obrigatório por segurança**) **Authentication → Sign In / Providers**: desligue **Allow new users to sign up**.
   Sem isso, alguém poderia criar diretamente no Supabase uma conta com o e-mail de um admin que ainda não exista.
   Isso só bloqueia cadastros feitos *direto* no Supabase. O cadastro pelo app continua
   funcionando, porque o servidor cria as contas com a chave secreta.

### 1.4 Criar os administradores (antes do deploy na Vercel)
Por segurança, o app **não deixa ninguém se cadastrar com e-mail de administrador**: os admins
são criados aqui.
1. **Authentication → Users → Add user → Create new user**.
2. E-mail `jorginhocenchef@gmail.com`, defina a senha e marque **Auto Confirm User**. Clique em **Create user**.
3. Repita para `luiscastellar.lc@outlook.com` (e para qualquer outro admin).

### 1.5 Copiar as chaves
1. Menu **Project Settings** (engrenagem) → **API Keys**.
2. Na seção **Secret keys**, copie a chave `sb_secret_...` (crie uma, se não houver).
   Se o seu projeto só mostrar as chaves antigas, use a **service_role** (aba *Legacy API keys*).
   ⚠️ Essa chave dá acesso total ao banco: só vai para a Vercel, nunca para o código nem para o WhatsApp.
3. Em **Project Settings → Data API** (ou na página inicial do projeto), copie a **Project URL**
   (`https://xxxx.supabase.co`).

---

## Parte 2 — Anthropic (leitura de nota fiscal, opcional)

1. Entre em https://console.anthropic.com → **API Keys** → **Create Key**. Copie a chave `sk-ant-...`.
2. Em **Billing**, adicione créditos. Cada nota lida custa alguns centavos de dólar.
3. Sem essa chave o app funciona normalmente, mas o botão 📷 avisa que a leitura automática
   está indisponível e oferece o lançamento manual.

---

## Parte 3 — Vercel (colocar no ar)

### 3.1 Deixar o código na branch principal
O código está na branch `claude/charming-carson-jjhd8v`. No GitHub, abra o repositório e faça o
merge dela na `main`. Se a `main` ainda não existir, há duas saídas:
- em **Settings → Branches**, defina essa branch como padrão; ou
- crie a `main` a partir dela.

### 3.2 Importar o projeto
1. Entre em https://vercel.com com sua conta do GitHub.
2. **Add New… → Project** → escolha `neyliane15/jorgeheleno` → **Import**.
   (Se o repositório não aparecer, clique em *Adjust GitHub App Permissions* e libere o acesso a ele.)
3. Em **Framework Preset** escolha **Other**. Deixe **Root Directory** como `./`.
   Não mexa em *Build Command* nem em *Output Directory*: o arquivo `vercel.json` já configura tudo.

### 3.3 Variáveis de ambiente
Ainda na tela de importação, abra **Environment Variables** e adicione:

| Nome | Valor |
|---|---|
| `SUPABASE_URL` | a Project URL do passo 1.5 |
| `SUPABASE_SECRET_KEY` | a chave `sb_secret_...` (ou service_role) |
| `ADMIN_EMAILS` | `luiscastellar.lc@outlook.com,jorginhocenchef@gmail.com` |
| `ANTHROPIC_API_KEY` | a chave `sk-ant-...` (opcional) |

Opcionais (só se quiser mudar o padrão):

| Nome | Padrão | Para que serve |
|---|---|---|
| `ALLOW_SIGNUP` | `true` | Com `false`, só entra quem você criar no painel do Supabase |
| `SESSION_DAYS` | `30` | Por quantos dias o login continua valendo |
| `POLL_MS` | `5000` | Intervalo de atualização "ao vivo", em milissegundos |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Modelo usado para ler as notas |

Clique em **Deploy** e aguarde cerca de 1 minuto.

### 3.4 Testar
1. Abra o endereço que a Vercel mostrar (ex.: `https://jorgeheleno.vercel.app`).
2. Confira a configuração: abra `https://SEU-ENDERECO/config.js`. Deve aparecer
   `window.JH_CFG={"api":"/api/jh","admins":[...]...}`.
3. Entre com o e-mail e a senha de admin criados no passo 1.4. Embaixo do topo deve aparecer
   **"🔄 Painéis dos administradores sincronizados"**.
4. Altere um preço, saia e entre de novo em outro aparelho: o preço tem que estar lá.
5. Teste com um cliente:
   - Em **Compartilhamentos**, adicione o e-mail do cliente (ou `todos`).
   - Em outra janela anônima, clique em **Cadastrar** com esse e-mail.
   - O cliente deve ver o cardápio; quando ele lançar uma nota, o lançamento aparece para o admin em **Atividade ao vivo**.

### 3.5 Domínio próprio (opcional)
Vercel → projeto → **Settings → Domains** → **Add** e siga as instruções de DNS.

---

## Parte 4 — Trazer os dados do aparelho antigo

A versão antiga guardava tudo **no próprio aparelho**, e o novo endereço começa com o cardápio
modelo. Para levar as suas alterações:
1. No aparelho/endereço antigo, entre como admin → **Compartilhamentos** → **Código** em cada
   cardápio → **Copiar / enviar**.
2. No novo endereço, entre como admin → **Importar código** → cole → **Importar**.
3. Se o importado for o cardápio principal, ajuste e apague o modelo pelo botão **Excluir**.

---

## Quem vê o quê

| Conta | O que vê e edita |
|---|---|
| **Usuário** (quem se cadastra pelo app) | Só o próprio cardápio ("Meu cardápio", criado no primeiro acesso) e os que criar com **+ Novo**. Os cardápios que um admin compartilhar com ele aparecem com 🔒, só para leitura. |
| **Administrador** (e-mails em `ADMIN_EMAILS`) | O cardápio mestre e, no seletor do topo, o cardápio de cada usuário, marcado com 👤 e o e-mail do dono. O admin pode abrir e editar qualquer um. A alteração chega ao usuário na hora e não mexe no cardápio mestre. |

## Lançar nota fiscal: foto, XML ou PDF

Na aba **Notas fiscais** (ou no botão **📷 Nota fiscal**), há três formas de lançar:

| Forma | Precisa da chave da Anthropic? | Observação |
|---|---|---|
| 📄 **XML da NF-e** | **Não** (lido no próprio navegador, sem custo) | É a mais precisa. O fornecedor envia o `.xml` por e-mail junto com a nota. Já desconta descontos por item e associa os itens aos insumos pelo nome. |
| 📑 **PDF da nota (DANFE ou cupom NFC-e)** | **Não**, para PDFs gerados pelo sistema do fornecedor | Lido no próprio navegador (confere quantidade × preço = total em cada linha). Só se não achar os itens, ou se o PDF for escaneado (imagem), usa a IA, caso a chave esteja cadastrada. |
| 📷 **Foto** | Sim | Até 4 fotos por vez. |

Em todos os casos, você confere item por item e escolhe o insumo antes de clicar em **Aplicar preços**.

## Manutenção do dia a dia

| Situação | O que fazer |
|---|---|
| Esqueceram a senha | Supabase → Authentication → Users → ⋮ no usuário → *Send password recovery*, ou apague e recrie |
| Novo administrador | **Antes**, procure o e-mail em Supabase → Authentication → Users. Se já existir uma conta que *não foi você* que criou (alguém pode ter se cadastrado pelo app com esse e-mail), apague-a. Depois crie o usuário (1.4) **e** só então adicione o e-mail em `ADMIN_EMAILS` na Vercel → Deployments → ⋮ → **Redeploy**. (Quem estiver em `ADMIN_EMAILS` vira admin com a senha que a conta tiver.) |
| Bloquear novos cadastros | `ALLOW_SIGNUP=false` na Vercel + Redeploy |
| Expulsar alguém | Supabase → Users → apague o usuário: as sessões dele são apagadas junto. (Só trocar a senha ou banir **não** derruba quem já está logado: nesse caso rode no SQL Editor `delete from jh_sessions where email = 'pessoa@exemplo.com';`) Tire também o e-mail dele em **Compartilhamentos**; se algum cardápio estiver para `todos` ou o cadastro ainda estiver aberto, ele pode se cadastrar de novo — use `ALLOW_SIGNUP=false` |
| Limitar gasto com a IA | console.anthropic.com → Limits: defina um teto mensal. Depois que os clientes se cadastrarem, use `ALLOW_SIGNUP=false` |
| Tentativas de login | Supabase → Authentication → Rate Limits: como todo login passa pelo servidor da Vercel, aumente o limite de sign-in se muitos usuários forem bloqueados ao mesmo tempo |
| Foto da nota não é lida | Fotos muito grandes ou em formato HEIC (iPhone) podem passar do limite de 4,5 MB da Vercel. Mande menos fotos por vez, use JPEG (iPhone: Ajustes → Câmera → Formatos → *Mais compatível*) ou use **+ Linha manual** |
| Ver erros | Vercel → projeto → **Logs** (procure também por `ALERTA`) |
| Backup | Supabase → Database → Backups (planos pagos), ou SQL Editor: `select * from jh_docs` → Export CSV |

## Rodar os testes (para desenvolvedores)

Rode cada comando abaixo separadamente. O primeiro instala as dependências:

```bash
npm install
```

Testes da API:

```bash
npm test
```

Testes do banco (exigem Postgres 16 instalado localmente):

```bash
bash test/sql/run.sh
```

Teste ponta a ponta com o frontend real (exige o Playwright e o Chromium instalados globalmente:
`npm i -g playwright && npx playwright install chromium`):

```bash
NODE_PATH="$(npm root -g)" npm run test:e2e
```

(`NODE_PATH` faz o `require('playwright')` achar a instalação global; dispensável se já estiver definido.)

Cardápio próprio de cada usuário e visão dos admins:

```bash
NODE_PATH="$(npm root -g)" node test/e2e/usuarios.mjs
```

Detalhes em `docs/REVISAO.md` (seção "Como rodar o e2e").
