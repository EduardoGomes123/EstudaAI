-- EstudAÍ v7: o aluno entra na turma e se cadastra sozinho (com o nome que ele digita),
-- e o professor lança as notas direto num boletim (matéria × bimestre).
-- Substitui a lista de chamada e as "avaliações" da v6.

-- Como o ano é dividido na turma (vale para o boletim que o professor preenche)
alter table public.estudai_turmas add column if not exists periodos smallint not null default 4;
alter table public.estudai_turmas add column if not exists nome_periodo text not null default 'bimestre';
do $$ begin
  alter table public.estudai_turmas add constraint estudai_turmas_periodos_ck check (periodos in (3, 4));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.estudai_turmas add constraint estudai_turmas_nome_periodo_ck check (nome_periodo in ('bimestre','trimestre','unidade','etapa'));
exception when duplicate_object then null; end $$;

-- Boletim: uma nota por aluno, matéria e período (0 a 10)
create table if not exists public.estudai_turma_boletim (
  aluno_id uuid not null references public.estudai_turma_alunos(id) on delete cascade,
  materia text not null check (char_length(materia) between 1 and 40),
  periodo smallint not null check (periodo between 1 and 4),
  nota numeric(4,2) not null check (nota between 0 and 10),
  atualizado timestamptz not null default now(),
  primary key (aluno_id, materia, periodo)
);
alter table public.estudai_turma_boletim enable row level security;
revoke all on public.estudai_turma_boletim from anon, authenticated;

-- Notas já lançadas na v6 (com matéria e período) passam para o boletim, na escala de 0 a 10
do $$ begin
  if to_regclass('public.estudai_turma_notas') is not null then
    insert into public.estudai_turma_boletim (aluno_id, materia, periodo, nota)
    select n.aluno_id, left(v.materia, 40), v.periodo, round(least(10, n.nota * 10 / v.nota_max), 2)
    from public.estudai_turma_notas n join public.estudai_turma_avaliacoes v on v.id = n.avaliacao_id
    where v.materia is not null and v.periodo is not null
    on conflict do nothing;
  end if;
end $$;

-- Sai o que a v6 tinha e não é mais usado
drop function if exists public.estudai_aluno_escolher(text, text, uuid);
drop function if exists public.estudai_prof_alunos_adicionar(text, text, jsonb);
drop function if exists public.estudai_prof_aluno_liberar(text, text, uuid);
drop function if exists public.estudai_prof_avaliacao_salvar(text, text, jsonb);
drop function if exists public.estudai_prof_avaliacao_remover(text, text, uuid);
drop table if exists public.estudai_turma_notas;
drop table if exists public.estudai_turma_avaliacoes;

-- Dados que o professor vê
create or replace function public.estudai_turma_prof_dados(p_turma uuid) returns jsonb
language sql security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'periodos', (select periodos from estudai_turmas where id = p_turma),
    'nome_periodo', (select nome_periodo from estudai_turmas where id = p_turma),
    'alunos', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', a.nome) order by lower(a.nome))
                        from estudai_turma_alunos a where a.turma_id = p_turma), '[]'::jsonb),
    'boletim', coalesce((select jsonb_agg(jsonb_build_object('aluno', b.aluno_id, 'materia', b.materia, 'periodo', b.periodo, 'nota', b.nota))
                        from estudai_turma_boletim b join estudai_turma_alunos a on a.id = b.aluno_id where a.turma_id = p_turma), '[]'::jsonb),
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado) order by r.criado desc)
                        from estudai_turma_recados r where r.turma_id = p_turma and not r.removido), '[]'::jsonb)
  )
$$;

-- Professor: como o ano é dividido
create or replace function public.estudai_prof_periodos(p_codigo text, p_segredo text, p_periodos int, p_nome text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  if p_periodos not in (3, 4) or p_nome not in ('bimestre','trimestre','unidade','etapa') then raise exception 'divisao invalida'; end if;
  update estudai_turmas set periodos = p_periodos, nome_periodo = p_nome where id = t.id;
  delete from estudai_turma_boletim b using estudai_turma_alunos a where a.id = b.aluno_id and a.turma_id = t.id and b.periodo > p_periodos;
  return estudai_turma_prof_dados(t.id);
end $$;

-- Professor: salva o boletim de uma matéria. p_notas = {aluno_id: [nota1, nota2, nota3, nota4]} (null = em branco)
create or replace function public.estudai_prof_boletim_salvar(p_codigo text, p_segredo text, p_materia text, p_notas jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; m text := left(trim(coalesce(p_materia,'')), 40); k text; lista jsonb; i int; v jsonb;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  if m = '' then raise exception 'escolha a materia'; end if;
  if jsonb_typeof(p_notas) <> 'object' then raise exception 'notas invalidas'; end if;
  for k, lista in select key, value from jsonb_each(p_notas) loop
    continue when not exists (select 1 from estudai_turma_alunos where id::text = k and turma_id = t.id);
    continue when jsonb_typeof(lista) <> 'array';
    for i in 1..least(jsonb_array_length(lista), t.periodos) loop
      v := lista -> (i - 1);
      if v is null or jsonb_typeof(v) = 'null' or (v #>> '{}') = '' then
        delete from estudai_turma_boletim where aluno_id = k::uuid and materia = m and periodo = i;
      else
        insert into estudai_turma_boletim (aluno_id, materia, periodo, nota)
        values (k::uuid, m, i, greatest(0, least(10, (v #>> '{}')::numeric)))
        on conflict (aluno_id, materia, periodo) do update set nota = excluded.nota, atualizado = now();
      end if;
    end loop;
  end loop;
  return estudai_turma_prof_dados(t.id);
end $$;

-- Aluno: entra na lista da turma com o nome que digitou (ou troca o nome)
create or replace function public.estudai_aluno_entrar(p_codigo text, p_aluno text, p_nome text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; h text; n text := left(trim(regexp_replace(coalesce(p_nome,''), '\s+', ' ', 'g')), 80);
begin
  select * into t from estudai_turmas where codigo = upper(regexp_replace(coalesce(p_codigo,''), '[^A-Za-z0-9]', '', 'g'));
  if not found or char_length(regexp_replace(coalesce(p_aluno,''), '[^A-Za-z0-9]', '', 'g')) < 12 then raise exception 'turma nao encontrada'; end if;
  if char_length(n) < 2 then raise exception 'digite seu nome'; end if;
  h := estudai_hash(p_aluno || t.codigo);
  if exists (select 1 from estudai_turma_alunos where turma_id = t.id and aluno_hash = h) then
    update estudai_turma_alunos set nome = n where turma_id = t.id and aluno_hash = h;
  else
    if (select count(*) from estudai_turma_alunos where turma_id = t.id) >= 80 then raise exception 'a turma ja tem 80 alunos'; end if;
    insert into estudai_turma_alunos (turma_id, nome, aluno_hash, vinculado) values (t.id, n, h, now());
  end if;
  insert into estudai_turma_membros (turma_id, aluno_hash) values (t.id, h)
  on conflict (turma_id, aluno_hash) do update set ultimo_acesso = now();
  return estudai_aluno_ver(p_codigo, p_aluno);
end $$;

-- Aluno: o próprio cadastro, as PRÓPRIAS notas do boletim e os recados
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
    'periodos', t.periodos, 'nome_periodo', t.nome_periodo,
    'boletim', case when a.id is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('materia', b.materia, 'periodo', b.periodo, 'nota', b.nota))
                from estudai_turma_boletim b where b.aluno_id = a.id), '[]'::jsonb) end,
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado) order by r.criado desc)
                from estudai_turma_recados r where r.turma_id = t.id and not r.removido and r.criado > now() - interval '60 days'), '[]'::jsonb)
  );
end $$;

revoke all on function public.estudai_turma_prof_dados(uuid) from public, anon, authenticated;
revoke all on function public.estudai_prof_periodos(text, text, int, text), public.estudai_prof_boletim_salvar(text, text, text, jsonb),
  public.estudai_aluno_entrar(text, text, text), public.estudai_aluno_ver(text, text) from public;
grant execute on function public.estudai_prof_periodos(text, text, int, text), public.estudai_prof_boletim_salvar(text, text, text, jsonb),
  public.estudai_aluno_entrar(text, text, text), public.estudai_aluno_ver(text, text) to anon, authenticated;
