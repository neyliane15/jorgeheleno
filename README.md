# Jorge Heleno · Fichas Técnicas

App de fichas técnicas, custos, CMV e lista de compras. O frontend fica em `public/index.html` e o
backend roda na **Vercel**, com **Supabase** (login e banco) e **Claude** (leitura de nota fiscal).

- **Como colocar no ar:** [docs/PASSO-A-PASSO.md](docs/PASSO-A-PASSO.md)
- **Contrato da API e regras de acesso:** [docs/ESPECIFICACAO.md](docs/ESPECIFICACAO.md)
- **Revisões:** [docs/REVISAO.md](docs/REVISAO.md) e [docs/REVISAO-DO-REVISOR.md](docs/REVISAO-DO-REVISOR.md)
- **Agentes usados na construção:** [.claude/agents/](.claude/agents/), com dois construtores, um revisor e um revisor do revisor

```
public/index.html          frontend (não alterado)
api/config.js              gera /config.js (window.JH_CFG) a partir das variáveis de ambiente
api/jh.js                  endpoint único POST /api/jh
lib/                       regras (handler), Supabase, Claude, HTTP
supabase/migrations/       schema do banco (rodar no SQL Editor)
supabase/verify.sql        conferência da instalação
test/                      testes da API, do banco (test/sql) e ponta a ponta (test/e2e)
```
