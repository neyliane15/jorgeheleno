-- =====================================================================
-- Jorge Heleno · Fichas Técnicas — migration inicial do banco (Supabase)
-- Fonte da verdade: docs/ESPECIFICACAO.md §5.
--
-- Idempotente: pode ser executada mais de uma vez no SQL Editor do Supabase
-- (create ... if not exists, create or replace, on conflict do nothing).
--
-- Acesso: SOMENTE o servidor (funções Vercel com a chave secreta / role
-- service_role, que ignora RLS) lê e grava estas tabelas. RLS fica ligada
-- sem nenhuma policy e os privilégios de anon/authenticated são revogados,
-- então a API pública (PostgREST) não expõe nada.
--
-- Itens além do texto literal da especificação (com motivo):
--  1. CHECK jsonb_typeof(value) = 'object' em jh_docs: a §3 exige que todo
--     value seja objeto JSON; garante também que o merge raso (||) da
--     jh_merge_doc sempre opere entre objetos.
--  2. jh_sessions.created_at / last_used_at com "not null default now()":
--     a especificação lista as colunas sem tipo; a renovação deslizante (§4)
--     depende de last_used_at estar preenchido.
--  3. Trigger BEFORE UPDATE (por linha) jh_docs_touch: mantém updated_at
--     correto também quando o servidor faz upsert/update direto (op "set").
--  4. Índices jh_sessions(user_id) e jh_sessions(expires_at): limpeza de
--     sessões expiradas e cascata ao apagar usuário.
--  5. GRANT explícito para service_role: no Supabase ele já recebe por
--     padrão, mas declarar deixa a migration autossuficiente.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

-- Documentos do app: coleção (col) + id do documento.
create table if not exists public.jh_docs (
  col        text        not null check (col in ('master', 'shared', 'clients')),
  id         text        not null check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  value      jsonb       not null check (jsonb_typeof(value) = 'object'),
  owner_id   uuid        null references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (col, id)
);

-- Sessões opacas: guarda-se apenas sha256(token), nunca o token.
create table if not exists public.jh_sessions (
  token_hash   text        primary key,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  email        text        not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_used_at timestamptz not null default now()
);

create index if not exists jh_sessions_user_id_idx    on public.jh_sessions (user_id);
create index if not exists jh_sessions_expires_at_idx on public.jh_sessions (expires_at);

-- Metadados chave/valor; a linha 'version' é o contador global de escritas.
create table if not exists public.jh_meta (
  k text   primary key,
  v bigint not null default 0
);

insert into public.jh_meta (k, v) values ('version', 0)
on conflict (k) do nothing;

-- ---------------------------------------------------------------------
-- Trigger de versão: +1 por comando (statement) que altere jh_docs.
-- Obs.: INSERT ... ON CONFLICT DO UPDATE (usado por jh_merge_doc e por
-- upsert) dispara os triggers de statement de INSERT e de UPDATE, logo soma
-- 2. Não é problema: o frontend só compara se 'ver' mudou; o contador é
-- sempre crescente.
-- SECURITY DEFINER para funcionar seja qual for o papel que escreve;
-- funções de trigger não podem ser chamadas diretamente.
-- ---------------------------------------------------------------------
create or replace function public.jh_bump_version()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.jh_meta (k, v) values ('version', 1)
  on conflict (k) do update set v = public.jh_meta.v + 1;
  return null;
end;
$$;

drop trigger if exists jh_docs_version on public.jh_docs;
create trigger jh_docs_version
  after insert or update or delete on public.jh_docs
  for each statement
  execute function public.jh_bump_version();

-- Mantém updated_at em qualquer UPDATE (inclusive upsert do "set").
create or replace function public.jh_docs_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists jh_docs_touch on public.jh_docs;
create trigger jh_docs_touch
  before update on public.jh_docs
  for each row
  execute function public.jh_docs_touch();

-- ---------------------------------------------------------------------
-- jh_merge_doc: upsert com merge raso atômico (op "update").
-- Cria o doc se não existir; senão value = value_atual || p_patch.
-- owner_id: usa p_owner quando informado; se nulo, mantém o atual.
-- ---------------------------------------------------------------------
create or replace function public.jh_merge_doc(p_col text, p_id text, p_patch jsonb, p_owner uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'jh_merge_doc: p_patch precisa ser um objeto JSON'
      using errcode = '22023';  -- invalid_parameter_value
  end if;

  insert into public.jh_docs as d (col, id, value, owner_id)
  values (p_col, p_id, p_patch, p_owner)
  on conflict (col, id) do update
    set value      = d.value || excluded.value,
        owner_id   = coalesce(excluded.owner_id, d.owner_id),
        updated_at = now();
end;
$$;

-- jh_version: valor atual do contador global (op "ver").
create or replace function public.jh_version()
returns bigint
language sql
stable
set search_path = public
as $$
  select coalesce((select v from public.jh_meta where k = 'version'), 0)::bigint;
$$;

-- ---------------------------------------------------------------------
-- Segurança: RLS ligada sem policies + revogação de anon/authenticated.
-- ---------------------------------------------------------------------
alter table public.jh_docs     enable row level security;
alter table public.jh_sessions enable row level security;
alter table public.jh_meta     enable row level security;

revoke all on table public.jh_docs, public.jh_sessions, public.jh_meta
  from public, anon, authenticated;

revoke all on function public.jh_merge_doc(text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.jh_version()                          from public, anon, authenticated;
revoke all on function public.jh_bump_version()                     from public, anon, authenticated;
revoke all on function public.jh_docs_touch()                       from public, anon, authenticated;

grant select, insert, update, delete on table public.jh_docs, public.jh_sessions, public.jh_meta
  to service_role;
grant execute on function public.jh_merge_doc(text, text, jsonb, uuid) to service_role;
grant execute on function public.jh_version()                          to service_role;
