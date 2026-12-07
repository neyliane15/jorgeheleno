-- =====================================================================
-- Conferência da instalação (cole no SQL Editor do Supabase e rode).
-- Resultado esperado: todas as linhas com ok = true.
-- Somente leitura: não altera nada.
-- =====================================================================
with checks(item, ok, detalhe) as (
  -- tabelas
  select 'tabela ' || t, to_regclass('public.' || t) is not null, null::text
    from unnest(array['jh_docs', 'jh_sessions', 'jh_meta']) t
  union all
  -- RLS ligada
  select 'RLS ligada em ' || c.relname, c.relrowsecurity, null
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('jh_docs', 'jh_sessions', 'jh_meta')
  union all
  -- nenhuma policy (só o servidor, que ignora RLS, acessa)
  select 'sem policies nas tabelas jh_*', count(*) = 0, count(*) || ' policy(ies)'
    from pg_policies where schemaname = 'public' and tablename in ('jh_docs', 'jh_sessions', 'jh_meta')
  union all
  -- linha de versão
  select 'linha jh_meta(version)', exists(select 1 from public.jh_meta where k = 'version'),
         (select 'v = ' || v from public.jh_meta where k = 'version')
  union all
  -- trigger de versão por statement
  select 'trigger jh_docs_version (statement)',
         exists(select 1 from pg_trigger
                 where tgrelid = 'public.jh_docs'::regclass and tgname = 'jh_docs_version'
                   and (tgtype & 1) = 0 and not tgisinternal), null
  union all
  -- funções com search_path fixo
  select 'função ' || f || ' com search_path=public',
         exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname = f and 'search_path=public' = any(p.proconfig)), null
    from unnest(array['jh_merge_doc', 'jh_version', 'jh_bump_version', 'jh_docs_touch']) f
  union all
  -- anon/authenticated sem acesso às tabelas
  select r || ' sem acesso a ' || t,
         not (has_table_privilege(r, 'public.' || t, 'select') or has_table_privilege(r, 'public.' || t, 'insert')
           or has_table_privilege(r, 'public.' || t, 'update') or has_table_privilege(r, 'public.' || t, 'delete')), null
    from unnest(array['anon', 'authenticated']) r, unnest(array['jh_docs', 'jh_sessions', 'jh_meta']) t
  union all
  -- anon/authenticated sem execute nas funções
  select r || ' sem execute em ' || f,
         not has_function_privilege(r, 'public.' || f, 'execute'), null
    from unnest(array['anon', 'authenticated']) r,
         unnest(array['jh_merge_doc(text,text,jsonb,uuid)', 'jh_version()']) f
  union all
  -- service_role (chave secreta do servidor) com acesso
  select 'service_role acessa ' || t,
         has_table_privilege('service_role', 'public.' || t, 'select,insert,update,delete'), null
    from unnest(array['jh_docs', 'jh_sessions', 'jh_meta']) t
  union all
  select 'service_role executa ' || f, has_function_privilege('service_role', 'public.' || f, 'execute'), null
    from unnest(array['jh_merge_doc(text,text,jsonb,uuid)', 'jh_version()']) f
)
select item, ok, detalhe from checks order by ok, item;

-- Versão atual do contador (opcional):
-- select public.jh_version() as versao_atual;
