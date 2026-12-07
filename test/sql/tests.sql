-- Testes da migration (executados por run.sh com ON_ERROR_STOP).
-- Cada bloco lança exceção se a verificação falhar.
\set ON_ERROR_STOP on
\pset footer off

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000001', 'cliente@ex.com'),
  ('00000000-0000-0000-0000-000000000002', 'admin@ex.com');

-- ---------- estrutura ----------
do $$
begin
  assert (select count(*) from jh_meta where k = 'version') = 1, 'linha version deve existir uma vez';
  assert (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname in ('jh_docs','jh_sessions','jh_meta')
            and c.relrowsecurity) = 3, 'RLS deve estar ligada nas 3 tabelas';
  assert (select count(*) from pg_policies where tablename like 'jh\_%') = 0, 'não deve haver policies';
  assert (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('jh_merge_doc','jh_version','jh_bump_version','jh_docs_touch')
            and 'search_path=public' = any(p.proconfig)) = 4, 'search_path fixo em todas as funções';
  raise notice 'OK estrutura';
end $$;

-- ---------- trigger de versão (por statement) ----------
do $$
declare v0 bigint; v1 bigint;
begin
  v0 := jh_version();
  insert into jh_docs (col, id, value) values
    ('master', 'main', '{"a":1}'), ('master', 'abc1234', '{"a":2}'), ('shared', 's1', '{"to":["todos"]}');
  v1 := jh_version();
  assert v1 = v0 + 1, format('insert multi-linha deve somar 1 (de %s para %s)', v0, v1);
  update jh_docs set value = value || '{"b":1}' where col = 'master';
  assert jh_version() = v0 + 2, 'update de 2 linhas deve somar 1';
  delete from jh_docs where col = 'shared';
  assert jh_version() = v0 + 3, 'delete deve somar 1';
  raise notice 'OK trigger de versão';
end $$;

-- ---------- jh_merge_doc ----------
do $$
declare v0 bigint; r record; t0 timestamptz;
begin
  v0 := jh_version();
  -- cria quando não existe
  perform jh_merge_doc('clients', '00000000-0000-0000-0000-000000000001',
                       '{"email":"cliente@ex.com","prices":{"x":{"p":1}}}',
                       '00000000-0000-0000-0000-000000000001');
  select * into r from jh_docs where col = 'clients' and id = '00000000-0000-0000-0000-000000000001';
  assert r.value = '{"email":"cliente@ex.com","prices":{"x":{"p":1}}}'::jsonb, 'merge deve criar o doc';
  assert r.owner_id = '00000000-0000-0000-0000-000000000001', 'owner deve ser gravado';
  -- INSERT ... ON CONFLICT dispara os triggers de statement de INSERT e de UPDATE: +2.
  assert jh_version() = v0 + 2, format('merge deve somar 2 à versão (somou %s)', jh_version() - v0);
  t0 := r.updated_at;

  -- merge raso: chave nova adicionada, chave existente substituída por inteiro, owner nulo mantém
  perform jh_merge_doc('clients', '00000000-0000-0000-0000-000000000001',
                       '{"prices":{"y":{"p":2}},"t":5}', null);
  select * into r from jh_docs where col = 'clients' and id = '00000000-0000-0000-0000-000000000001';
  assert r.value = '{"email":"cliente@ex.com","prices":{"y":{"p":2}},"t":5}'::jsonb,
    format('merge raso incorreto: %s', r.value);
  assert r.owner_id = '00000000-0000-0000-0000-000000000001', 'owner nulo não deve apagar o atual';
  assert jh_version() = v0 + 4, 'segundo merge deve somar 2';

  -- patch inválido
  begin
    perform jh_merge_doc('master', 'main', '[1,2]', null);
    raise exception 'patch array deveria falhar';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform jh_merge_doc('master', 'main', null, null);
    raise exception 'patch nulo deveria falhar';
  exception when invalid_parameter_value then null;
  end;
  -- coleção / id inválidos
  begin
    perform jh_merge_doc('outra', 'x', '{}', null);
    raise exception 'col inválida deveria falhar';
  exception when check_violation then null;
  end;
  begin
    perform jh_merge_doc('master', 'a/b', '{}', null);
    raise exception 'id inválido deveria falhar';
  exception when check_violation then null;
  end;
  begin
    perform jh_merge_doc('master', repeat('a', 65), '{}', null);
    raise exception 'id longo deveria falhar';
  exception when check_violation then null;
  end;
  begin
    insert into jh_docs (col, id, value) values ('master', 'arr', '[1]');
    raise exception 'value array deveria falhar';
  exception when check_violation then null;
  end;
  raise notice 'OK jh_merge_doc';
end $$;

-- ---------- updated_at em update direto ----------
do $$
declare t0 timestamptz; t1 timestamptz;
begin
  update jh_docs set updated_at = '2000-01-01' where col = 'master' and id = 'main';
  select updated_at into t0 from jh_docs where col = 'master' and id = 'main';
  assert t0 > '2001-01-01', 'trigger touch deve sobrescrever updated_at';
  raise notice 'OK updated_at';
end $$;

-- ---------- chaves estrangeiras ----------
do $$
begin
  insert into jh_sessions (token_hash, user_id, email, expires_at)
  values ('h1', '00000000-0000-0000-0000-000000000001', 'cliente@ex.com', now() + interval '30 days');
  delete from auth.users where id = '00000000-0000-0000-0000-000000000001';
  assert (select count(*) from jh_sessions where token_hash = 'h1') = 0, 'sessão deve cair em cascata';
  assert (select owner_id from jh_docs where col = 'clients' and id = '00000000-0000-0000-0000-000000000001') is null,
    'owner_id deve virar null';
  raise notice 'OK chaves estrangeiras';
end $$;

-- ---------- permissões ----------
do $$
declare r text; t text; f text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach t in array array['public.jh_docs', 'public.jh_sessions', 'public.jh_meta'] loop
      assert not has_table_privilege(r, t, 'select'), format('%s não pode ler %s', r, t);
      assert not has_table_privilege(r, t, 'insert'), format('%s não pode inserir %s', r, t);
      assert not has_table_privilege(r, t, 'update'), format('%s não pode alterar %s', r, t);
      assert not has_table_privilege(r, t, 'delete'), format('%s não pode apagar %s', r, t);
    end loop;
    foreach f in array array['public.jh_merge_doc(text,text,jsonb,uuid)', 'public.jh_version()',
                             'public.jh_bump_version()', 'public.jh_docs_touch()'] loop
      assert not has_function_privilege(r, f, 'execute'), format('%s não pode executar %s', r, f);
    end loop;
  end loop;
  assert has_table_privilege('service_role', 'public.jh_docs', 'select,insert,update,delete'), 'service_role em jh_docs';
  assert has_table_privilege('service_role', 'public.jh_sessions', 'select,insert,update,delete'), 'service_role em jh_sessions';
  assert has_function_privilege('service_role', 'public.jh_merge_doc(text,text,jsonb,uuid)', 'execute'), 'service_role merge';
  assert has_function_privilege('service_role', 'public.jh_version()', 'execute'), 'service_role version';
  raise notice 'OK privilégios declarados';
end $$;

-- Tentativas reais assumindo os papéis.
set role anon;
do $$
begin
  begin perform 1 from public.jh_docs; raise exception 'anon leu jh_docs';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.jh_sessions; raise exception 'anon leu jh_sessions';
  exception when insufficient_privilege then null; end;
  begin perform public.jh_version(); raise exception 'anon executou jh_version';
  exception when insufficient_privilege then null; end;
  begin perform public.jh_merge_doc('master', 'x', '{}', null); raise exception 'anon executou jh_merge_doc';
  exception when insufficient_privilege then null; end;
  raise notice 'OK anon bloqueado';
end $$;
reset role;

set role authenticated;
do $$
begin
  begin perform 1 from public.jh_meta; raise exception 'authenticated leu jh_meta';
  exception when insufficient_privilege then null; end;
  begin insert into public.jh_docs (col, id, value) values ('master', 'z', '{}'); raise exception 'authenticated inseriu';
  exception when insufficient_privilege then null; end;
  begin perform public.jh_merge_doc('master', 'x', '{}', null); raise exception 'authenticated executou jh_merge_doc';
  exception when insufficient_privilege then null; end;
  raise notice 'OK authenticated bloqueado';
end $$;
reset role;

-- service_role (BYPASSRLS) opera normalmente, como o servidor Vercel.
set role service_role;
do $$
declare v0 bigint;
begin
  v0 := public.jh_version();
  perform public.jh_merge_doc('shared', 'srv1', '{"name":"x","to":["todos"]}', '00000000-0000-0000-0000-000000000002');
  assert public.jh_version() = v0 + 2, 'service_role: merge soma versão';
  insert into public.jh_docs (col, id, value) values ('master', 'srv2', '{"a":1}')
    on conflict (col, id) do update set value = excluded.value;
  insert into public.jh_sessions (token_hash, user_id, email, expires_at)
    values ('h2', '00000000-0000-0000-0000-000000000002', 'admin@ex.com', now() + interval '30 days');
  delete from public.jh_sessions where expires_at < now();
  assert (select count(*) from public.jh_docs where id in ('srv1', 'srv2')) = 2, 'service_role lê docs';
  delete from public.jh_docs where id = 'srv2';
  -- merge (+2) + upsert (+2) + delete (+1)
  assert public.jh_version() = v0 + 5, format('service_role: versão final (somou %s)', public.jh_version() - v0);
  raise notice 'OK service_role';
end $$;
reset role;

select 'TODOS OS TESTES PASSARAM' as resultado;
