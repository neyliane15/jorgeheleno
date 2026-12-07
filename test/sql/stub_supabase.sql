-- Stub mínimo do ambiente Supabase para testar a migration em Postgres local.
-- Cria os papéis anon/authenticated/service_role, o schema auth com
-- auth.users(id uuid) e os privilégios padrão que o Supabase concede no
-- schema public (para provar que a migration os revoga).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

create schema if not exists auth;
create table if not exists auth.users (
  id    uuid primary key default gen_random_uuid(),
  email text
);

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to service_role;
grant select on auth.users to service_role;

-- Como no Supabase: tudo que for criado em public é concedido aos 3 papéis.
alter default privileges in schema public grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
