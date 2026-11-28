-- EstudAÍ v6: modo professor — lista de alunos, notas individuais e recados.
-- Como nas versões anteriores, o app só usa as funções abaixo (security definer).
-- O professor prova que é dono da turma com o segredo; o aluno, com o código do próprio aparelho.
-- Cada aluno só recebe a própria nota. O professor vê a turma toda.

-- Lista de chamada da turma
create table if not exists public.estudai_turma_alunos (
  id uuid primary key default gen_random_uuid(),
  turma_id uuid not null references public.estudai_turmas(id) on delete cascade,
  nome text not null check (char_length(nome) between 1 and 80),
  ordem smallint not null default 0,
  aluno_hash text,              -- aparelho que escolheu este nome (nulo = ninguém ainda)
  vinculado timestamptz,
  criado timestamptz not null default now()
);
alter table public.estudai_turma_alunos enable row level security;
revoke all on public.estudai_turma_alunos from anon, authenticated;
create index if not exists estudai_turma_alunos_turma on public.estudai_turma_alunos (turma_id, ordem);
create unique index if not exists estudai_turma_alunos_hash on public.estudai_turma_alunos (turma_id, aluno_hash) where aluno_hash is not null;

-- Avaliações (prova, trabalho, teste...) e a nota de cada aluno
create table if not exists public.estudai_turma_avaliacoes (
  id uuid primary key default gen_random_uuid(),
  turma_id uuid not null references public.estudai_turmas(id) on delete cascade,
  titulo text not null check (char_length(titulo) between 1 and 80),
  materia text check (char_length(materia) <= 40),
  periodo smallint check (periodo between 1 and 4),
  data date,
  nota_max numeric(5,2) not null default 10 check (nota_max > 0 and nota_max <= 1000),
  criado timestamptz not null default now(),
  atualizado timestamptz not null default now()
);
alter table public.estudai_turma_avaliacoes enable row level security;
revoke all on public.estudai_turma_avaliacoes from anon, authenticated;
create index if not exists estudai_turma_avaliacoes_turma on public.estudai_turma_avaliacoes (turma_id, criado desc);

create table if not exists public.estudai_turma_notas (
  avaliacao_id uuid not null references public.estudai_turma_avaliacoes(id) on delete cascade,
  aluno_id uuid not null references public.estudai_turma_alunos(id) on delete cascade,
  nota numeric(6,2) not null check (nota >= 0),
  primary key (avaliacao_id, aluno_id)
);
alter table public.estudai_turma_notas enable row level security;
revoke all on public.estudai_turma_notas from anon, authenticated;

-- Recados do professor para a turma
create table if not exists public.estudai_turma_recados (
  id uuid primary key default gen_random_uuid(),
  turma_id uuid not null references public.estudai_turmas(id) on delete cascade,
  texto text not null check (char_length(texto) between 1 and 600),
  criado timestamptz not null default now(),
  removido boolean not null default false
);
alter table public.estudai_turma_recados enable row level security;
revoke all on public.estudai_turma_recados from anon, authenticated;
create index if not exists estudai_turma_recados_turma on public.estudai_turma_recados (turma_id, criado desc);

-- ===== ajudantes internos =====
create or replace function public.estudai_turma_dono(p_codigo text, p_segredo text) returns public.estudai_turmas
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  select * into t from estudai_turmas where codigo = upper(regexp_replace(coalesce(p_codigo,''), '[^A-Za-z0-9]', '', 'g'));
  if not found or t.segredo_hash <> estudai_hash(p_segredo) then raise exception 'sem permissao nesta turma'; end if;
  return t;
end $$;

create or replace function public.estudai_turma_prof_dados(p_turma uuid) returns jsonb
language sql security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'alunos', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', a.nome, 'entrou', a.aluno_hash is not null) order by a.ordem, a.nome)
                        from estudai_turma_alunos a where a.turma_id = p_turma), '[]'::jsonb),
    'avaliacoes', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'titulo', v.titulo, 'materia', v.materia, 'periodo', v.periodo, 'data', v.data, 'max', v.nota_max,
                        'notas', coalesce((select jsonb_object_agg(n.aluno_id::text, n.nota) from estudai_turma_notas n where n.avaliacao_id = v.id), '{}'::jsonb))
                        order by v.criado desc)
                        from estudai_turma_avaliacoes v where v.turma_id = p_turma), '[]'::jsonb),
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado) order by r.criado desc)
                        from estudai_turma_recados r where r.turma_id = p_turma and not r.removido), '[]'::jsonb)
  )
$$;

-- ===== professor =====
create or replace function public.estudai_prof_ver(p_codigo text, p_segredo text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  return jsonb_build_object('codigo', t.codigo, 'nome', t.nome, 'escola', t.escola) || estudai_turma_prof_dados(t.id);
end $$;

-- Acrescenta nomes à lista (ignora repetidos)
create or replace function public.estudai_prof_alunos_adicionar(p_codigo text, p_segredo text, p_nomes jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; n text; base smallint;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  if jsonb_typeof(p_nomes) <> 'array' or jsonb_array_length(p_nomes) > 80 then raise exception 'lista invalida'; end if;
  select coalesce(max(ordem), 0) into base from estudai_turma_alunos where turma_id = t.id;
  for n in select left(trim(regexp_replace(value #>> '{}', '\s+', ' ', 'g')), 80) from jsonb_array_elements(p_nomes) loop
    continue when n is null or n = '';
    continue when exists (select 1 from estudai_turma_alunos where turma_id = t.id and lower(nome) = lower(n));
    if (select count(*) from estudai_turma_alunos where turma_id = t.id) >= 80 then exit; end if;
    base := base + 1;
    insert into estudai_turma_alunos (turma_id, nome, ordem) values (t.id, n, base);
  end loop;
  return estudai_turma_prof_dados(t.id);
end $$;

-- Tira o aluno da lista (as notas dele somem junto)
create or replace function public.estudai_prof_aluno_remover(p_codigo text, p_segredo text, p_aluno uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  delete from estudai_turma_alunos where id = p_aluno and turma_id = t.id;
  return estudai_turma_prof_dados(t.id);
end $$;

-- Libera o nome para outro aparelho (aluno trocou de celular ou escolheu o nome errado)
create or replace function public.estudai_prof_aluno_liberar(p_codigo text, p_segredo text, p_aluno uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  update estudai_turma_alunos set aluno_hash = null, vinculado = null where id = p_aluno and turma_id = t.id;
  return estudai_turma_prof_dados(t.id);
end $$;

-- Cria ou atualiza uma avaliação com as notas: {id?, titulo, materia, periodo, data, max, notas: {aluno_id: nota ou null}}
create or replace function public.estudai_prof_avaliacao_salvar(p_codigo text, p_segredo text, p_av jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; vid uuid; mx numeric; k text; v jsonb;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  if jsonb_typeof(p_av) <> 'object' then raise exception 'avaliacao invalida'; end if;
  mx := coalesce(nullif(p_av->>'max','')::numeric, 10);
  if mx <= 0 or mx > 1000 then raise exception 'nota maxima invalida'; end if;
  if (p_av->>'id') is not null then
    update estudai_turma_avaliacoes set
      titulo = left(coalesce(nullif(trim(p_av->>'titulo'),''), 'Avaliação'), 80),
      materia = left(nullif(trim(p_av->>'materia'),''), 40),
      periodo = case when (p_av->>'periodo') ~ '^[1-4]$' then (p_av->>'periodo')::smallint end,
      data = case when (p_av->>'data') ~ '^\d{4}-\d{2}-\d{2}$' then (p_av->>'data')::date end,
      nota_max = mx, atualizado = now()
    where id = (p_av->>'id')::uuid and turma_id = t.id
    returning id into vid;
    if vid is null then raise exception 'avaliacao nao encontrada'; end if;
  else
    if (select count(*) from estudai_turma_avaliacoes where turma_id = t.id) >= 300 then raise exception 'limite de avaliacoes'; end if;
    insert into estudai_turma_avaliacoes (turma_id, titulo, materia, periodo, data, nota_max)
    values (t.id, left(coalesce(nullif(trim(p_av->>'titulo'),''), 'Avaliação'), 80), left(nullif(trim(p_av->>'materia'),''), 40),
      case when (p_av->>'periodo') ~ '^[1-4]$' then (p_av->>'periodo')::smallint end,
      case when (p_av->>'data') ~ '^\d{4}-\d{2}-\d{2}$' then (p_av->>'data')::date end, mx)
    returning id into vid;
  end if;
  if jsonb_typeof(p_av->'notas') = 'object' then
    for k, v in select key, value from jsonb_each(p_av->'notas') loop
      continue when not exists (select 1 from estudai_turma_alunos where id::text = k and turma_id = t.id);
      if v is null or jsonb_typeof(v) = 'null' or (v #>> '{}') = '' then
        delete from estudai_turma_notas where avaliacao_id = vid and aluno_id = k::uuid;
      else
        insert into estudai_turma_notas (avaliacao_id, aluno_id, nota)
        values (vid, k::uuid, greatest(0, least(mx, (v #>> '{}')::numeric)))
        on conflict (avaliacao_id, aluno_id) do update set nota = excluded.nota;
      end if;
    end loop;
  end if;
  return estudai_turma_prof_dados(t.id);
end $$;

create or replace function public.estudai_prof_avaliacao_remover(p_codigo text, p_segredo text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  delete from estudai_turma_avaliacoes where id = p_id and turma_id = t.id;
  return estudai_turma_prof_dados(t.id);
end $$;

create or replace function public.estudai_prof_recado_enviar(p_codigo text, p_segredo text, p_texto text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  if char_length(trim(coalesce(p_texto,''))) = 0 then raise exception 'recado vazio'; end if;
  if (select count(*) from estudai_turma_recados where turma_id = t.id and criado > now() - interval '1 day') >= 30 then raise exception 'muitos recados hoje'; end if;
  insert into estudai_turma_recados (turma_id, texto) values (t.id, left(trim(p_texto), 600));
  return estudai_turma_prof_dados(t.id);
end $$;

create or replace function public.estudai_prof_recado_remover(p_codigo text, p_segredo text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  update estudai_turma_recados set removido = true where id = p_id and turma_id = t.id;
  return estudai_turma_prof_dados(t.id);
end $$;

-- ===== aluno =====
-- Devolve o nome escolhido, as notas DESTE aluno e os recados. Se ainda não escolheu, devolve os nomes livres.
create or replace function public.estudai_aluno_ver(p_codigo text, p_aluno text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; h text; a record;
begin
  select * into t from estudai_turmas where codigo = upper(regexp_replace(coalesce(p_codigo,''), '[^A-Za-z0-9]', '', 'g'));
  if not found or char_length(regexp_replace(coalesce(p_aluno,''), '[^A-Za-z0-9]', '', 'g')) < 12 then return null; end if;
  h := estudai_hash(p_aluno || t.codigo);
  select id, nome into a from estudai_turma_alunos where turma_id = t.id and aluno_hash = h;
  return jsonb_build_object(
    'eu', case when a.id is null then null else jsonb_build_object('id', a.id, 'nome', a.nome) end,
    'tem_lista', exists (select 1 from estudai_turma_alunos where turma_id = t.id),
    'livres', case when a.id is null then coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'nome', x.nome) order by x.ordem, x.nome)
                from estudai_turma_alunos x where x.turma_id = t.id and x.aluno_hash is null), '[]'::jsonb) else '[]'::jsonb end,
    'notas', case when a.id is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'titulo', v.titulo, 'materia', v.materia,
                'periodo', v.periodo, 'data', v.data, 'max', v.nota_max, 'nota', n.nota) order by v.data nulls last, v.criado)
                from estudai_turma_avaliacoes v join estudai_turma_notas n on n.avaliacao_id = v.id and n.aluno_id = a.id
                where v.turma_id = t.id), '[]'::jsonb) end,
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado) order by r.criado desc)
                from estudai_turma_recados r where r.turma_id = t.id and not r.removido and r.criado > now() - interval '60 days'), '[]'::jsonb)
  );
end $$;

-- Aluno escolhe o próprio nome na lista (uma vez; o professor pode liberar depois)
create or replace function public.estudai_aluno_escolher(p_codigo text, p_aluno text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; h text; ok uuid;
begin
  select * into t from estudai_turmas where codigo = upper(regexp_replace(coalesce(p_codigo,''), '[^A-Za-z0-9]', '', 'g'));
  if not found or char_length(regexp_replace(coalesce(p_aluno,''), '[^A-Za-z0-9]', '', 'g')) < 12 then raise exception 'turma nao encontrada'; end if;
  h := estudai_hash(p_aluno || t.codigo);
  if exists (select 1 from estudai_turma_alunos where turma_id = t.id and aluno_hash = h) then raise exception 'voce ja escolheu seu nome; peca ao professor para liberar'; end if;
  update estudai_turma_alunos set aluno_hash = h, vinculado = now()
  where id = p_id and turma_id = t.id and aluno_hash is null
  returning id into ok;
  if ok is null then raise exception 'esse nome ja foi escolhido; fale com o professor'; end if;
  insert into estudai_turma_membros (turma_id, aluno_hash) values (t.id, h)
  on conflict (turma_id, aluno_hash) do update set ultimo_acesso = now();
  return estudai_aluno_ver(p_codigo, p_aluno);
end $$;

revoke all on function public.estudai_turma_dono(text, text), public.estudai_turma_prof_dados(uuid) from public, anon, authenticated;
revoke all on function
  public.estudai_prof_ver(text, text), public.estudai_prof_alunos_adicionar(text, text, jsonb),
  public.estudai_prof_aluno_remover(text, text, uuid), public.estudai_prof_aluno_liberar(text, text, uuid),
  public.estudai_prof_avaliacao_salvar(text, text, jsonb), public.estudai_prof_avaliacao_remover(text, text, uuid),
  public.estudai_prof_recado_enviar(text, text, text), public.estudai_prof_recado_remover(text, text, uuid),
  public.estudai_aluno_ver(text, text), public.estudai_aluno_escolher(text, text, uuid) from public;
grant execute on function
  public.estudai_prof_ver(text, text), public.estudai_prof_alunos_adicionar(text, text, jsonb),
  public.estudai_prof_aluno_remover(text, text, uuid), public.estudai_prof_aluno_liberar(text, text, uuid),
  public.estudai_prof_avaliacao_salvar(text, text, jsonb), public.estudai_prof_avaliacao_remover(text, text, uuid),
  public.estudai_prof_recado_enviar(text, text, text), public.estudai_prof_recado_remover(text, text, uuid),
  public.estudai_aluno_ver(text, text), public.estudai_aluno_escolher(text, text, uuid) to anon, authenticated;
