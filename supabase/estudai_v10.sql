-- EstudAÍ v10: área do responsável (acompanha um aluno, só leitura) e da direção (escola inteira).

-- Escolas
create table if not exists public.estudai_escolas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (char_length(nome) between 1 and 80),
  criado timestamptz not null default now()
);
create unique index if not exists estudai_escolas_nome on public.estudai_escolas (lower(nome));
alter table public.estudai_escolas enable row level security;
revoke all on public.estudai_escolas from anon, authenticated;

-- PIN de professor ou de direção, ligado a uma escola
alter table public.estudai_pins add column if not exists tipo text not null default 'professor';
do $$ begin alter table public.estudai_pins add constraint estudai_pins_tipo_ck check (tipo in ('professor','direcao'));
exception when duplicate_object then null; end $$;
alter table public.estudai_pins add column if not exists escola_id uuid references public.estudai_escolas(id) on delete set null;
insert into public.estudai_escolas (nome) select distinct trim(escola) from public.estudai_pins where coalesce(trim(escola),'') <> ''
  on conflict do nothing;
update public.estudai_pins p set escola_id = e.id from public.estudai_escolas e where p.escola_id is null and lower(trim(p.escola)) = lower(e.nome);

-- Recados: do professor ou da direção (um envio da direção vira um recado em cada turma, mesmo lote)
alter table public.estudai_turma_recados add column if not exists origem text not null default 'professor';
do $$ begin alter table public.estudai_turma_recados add constraint estudai_recados_origem_ck check (origem in ('professor','direcao'));
exception when duplicate_object then null; end $$;
alter table public.estudai_turma_recados add column if not exists lote uuid;

-- Código do responsável: gerado pelo aluno, dá acesso só de leitura às coisas dele
create table if not exists public.estudai_responsaveis (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid not null unique references public.estudai_turma_alunos(id) on delete cascade,
  codigo text not null unique,
  criado timestamptz not null default now(),
  ultimo_uso timestamptz
);
alter table public.estudai_responsaveis enable row level security;
revoke all on public.estudai_responsaveis from anon, authenticated;

-- ===== PIN =====
create or replace function public.estudai_escola_id(p_nome text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare n text := left(trim(coalesce(p_nome,'')), 80); eid uuid;
begin
  if n = '' then return null; end if;
  select id into eid from estudai_escolas where lower(nome) = lower(n);
  if eid is null then insert into estudai_escolas (nome) values (n) returning id into eid; end if;
  return eid;
end $$;

create or replace function public.estudai_pin_validar(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins; esc text;
begin
  perform pg_sleep(0.4);
  select * into r from estudai_pins where pin = estudai_pin_limpo(p_pin) and ativo;
  if not found then return jsonb_build_object('ok', false); end if;
  update estudai_pins set ultimo_uso = now() where id = r.id;
  select nome into esc from estudai_escolas where id = r.escola_id;
  return jsonb_build_object('ok', true, 'tipo', r.tipo, 'professor', r.professor, 'escola', coalesce(esc, r.escola));
end $$;

create or replace function public.estudai_turma_criar(p_nome text, p_escola text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c text; s text; pid uuid; esc text;
begin
  select p.id, coalesce(e.nome, p.escola) into pid, esc from estudai_pins p left join estudai_escolas e on e.id = p.escola_id
  where p.pin = estudai_pin_limpo(p_pin) and p.ativo and p.tipo = 'professor';
  if pid is null then perform pg_sleep(0.4); raise exception 'PIN de professor invalido. Peca um PIN para a direcao da escola.'; end if;
  if char_length(trim(coalesce(p_nome,''))) = 0 then raise exception 'nome da turma vazio'; end if;
  loop
    c := estudai_codigo(6);
    exit when not exists (select 1 from estudai_turmas where codigo = c);
  end loop;
  s := estudai_codigo(16);
  insert into estudai_turmas (codigo, nome, escola, segredo_hash, pin_id)
  values (c, left(trim(p_nome), 60), coalesce(nullif(left(trim(coalesce(p_escola,'')), 80), ''), esc), estudai_hash(s), pid);
  update estudai_pins set ultimo_uso = now() where id = pid;
  return jsonb_build_object('codigo', c, 'segredo', s, 'nome', left(trim(p_nome), 60));
end $$;

-- ===== administração =====
create or replace function public.estudai_admin_pins(p_admin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not estudai_admin_ok(p_admin) then raise exception 'codigo de administrador invalido'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'pin', p.pin, 'tipo', p.tipo, 'professor', p.professor,
      'escola', coalesce(e.nome, p.escola), 'ativo', p.ativo, 'criado', p.criado, 'ultimo_uso', p.ultimo_uso,
      'turmas', (select count(*) from estudai_turmas t where t.pin_id = p.id)) order by p.tipo desc, p.criado desc)
    from estudai_pins p left join estudai_escolas e on e.id = p.escola_id), '[]'::jsonb);
end $$;

-- versão nova com o tipo do PIN (a de 3 parâmetros sai)
create or replace function public.estudai_admin_pin_criar(p_admin text, p_professor text, p_escola text, p_tipo text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare novo text; eid uuid;
begin
  if not estudai_admin_ok(p_admin) then raise exception 'codigo de administrador invalido'; end if;
  if char_length(trim(coalesce(p_professor,''))) = 0 then raise exception 'escreva o nome'; end if;
  if coalesce(p_tipo,'professor') not in ('professor','direcao') then raise exception 'tipo invalido'; end if;
  eid := estudai_escola_id(p_escola);
  if p_tipo = 'direcao' and eid is null then raise exception 'o PIN de direcao precisa do nome da escola'; end if;
  loop
    novo := estudai_codigo(8);
    exit when not exists (select 1 from estudai_pins where pin = novo);
  end loop;
  insert into estudai_pins (pin, professor, escola, escola_id, tipo)
  values (novo, left(trim(p_professor), 80), nullif(left(trim(coalesce(p_escola,'')), 80), ''), eid, coalesce(p_tipo,'professor'));
  return estudai_admin_pins(p_admin);
end $$;
revoke execute on function public.estudai_admin_pin_criar(text, text, text) from anon, authenticated, public;

-- ===== direção =====
create or replace function public.estudai_dir_dono(p_pin text) returns estudai_pins
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins;
begin
  select * into r from estudai_pins where pin = estudai_pin_limpo(p_pin) and ativo and tipo = 'direcao' and escola_id is not null;
  if not found then perform pg_sleep(0.4); raise exception 'PIN de direcao invalido ou desativado'; end if;
  return r;
end $$;

create or replace function public.estudai_dir_dados(p_escola uuid) returns jsonb
language sql security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'escola', (select nome from estudai_escolas where id = p_escola),
    'professores', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'pin', p.pin, 'professor', p.professor, 'ativo', p.ativo,
        'ultimo_uso', p.ultimo_uso, 'turmas', (select count(*) from estudai_turmas t where t.pin_id = p.id)) order by p.ativo desc, lower(p.professor))
      from estudai_pins p where p.escola_id = p_escola and p.tipo = 'professor'), '[]'::jsonb),
    'turmas', coalesce((select jsonb_agg(jsonb_build_object('codigo', t.codigo, 'nome', t.nome, 'professor', p.professor,
        'alunos', (select count(*) from estudai_turma_alunos a where a.turma_id = t.id),
        'media', (select round(avg(b.nota), 2) from estudai_turma_boletim b join estudai_turma_alunos a on a.id = b.aluno_id where a.turma_id = t.id and b.nota is not null),
        'abaixo', (select count(distinct a.id) from estudai_turma_boletim b join estudai_turma_alunos a on a.id = b.aluno_id where a.turma_id = t.id and b.nota < 6))
        order by lower(t.nome))
      from estudai_turmas t join estudai_pins p on p.id = t.pin_id where p.escola_id = p_escola), '[]'::jsonb),
    'recados', coalesce((select jsonb_agg(x order by x->>'criado' desc) from (
        select jsonb_build_object('lote', r.lote, 'texto', min(r.texto), 'criado', min(r.criado), 'turmas', count(*)) x
        from estudai_turma_recados r join estudai_turmas t on t.id = r.turma_id join estudai_pins p on p.id = t.pin_id
        where p.escola_id = p_escola and r.origem = 'direcao' and not r.removido and r.lote is not null
        group by r.lote) s), '[]'::jsonb)
  )
$$;

create or replace function public.estudai_dir_ver(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins;
begin
  r := estudai_dir_dono(p_pin);
  update estudai_pins set ultimo_uso = now() where id = r.id;
  return estudai_dir_dados(r.escola_id);
end $$;

create or replace function public.estudai_dir_turma(p_pin text, p_codigo text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins; t estudai_turmas; prof text;
begin
  r := estudai_dir_dono(p_pin);
  select tt.* into t from estudai_turmas tt join estudai_pins p on p.id = tt.pin_id
  where tt.codigo = upper(regexp_replace(coalesce(p_codigo,''), '[^A-Za-z0-9]', '', 'g')) and p.escola_id = r.escola_id;
  if not found then raise exception 'turma nao encontrada nesta escola'; end if;
  select professor into prof from estudai_pins where id = t.pin_id;
  return jsonb_build_object('codigo', t.codigo, 'nome', t.nome, 'professor', prof, 'periodos', t.periodos, 'nome_periodo', t.nome_periodo, 'modelo', t.modelo_nota,
    'alunos', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', a.nome) order by lower(a.nome)) from estudai_turma_alunos a where a.turma_id = t.id), '[]'::jsonb),
    'boletim', coalesce((select jsonb_agg(jsonb_build_object('aluno', b.aluno_id, 'materia', b.materia, 'periodo', b.periodo, 'nota', b.nota, 'p1', b.p1, 'avg', b.nota_avg, 'pac', b.pac))
      from estudai_turma_boletim b join estudai_turma_alunos a on a.id = b.aluno_id where a.turma_id = t.id), '[]'::jsonb));
end $$;

create or replace function public.estudai_dir_pin_criar(p_pin text, p_professor text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins; novo text; esc text;
begin
  r := estudai_dir_dono(p_pin);
  if char_length(trim(coalesce(p_professor,''))) = 0 then raise exception 'escreva o nome do professor'; end if;
  if (select count(*) from estudai_pins where escola_id = r.escola_id) >= 300 then raise exception 'limite de PINs da escola'; end if;
  select nome into esc from estudai_escolas where id = r.escola_id;
  loop
    novo := estudai_codigo(8);
    exit when not exists (select 1 from estudai_pins where pin = novo);
  end loop;
  insert into estudai_pins (pin, professor, escola, escola_id, tipo) values (novo, left(trim(p_professor), 80), esc, r.escola_id, 'professor');
  return estudai_dir_dados(r.escola_id);
end $$;

create or replace function public.estudai_dir_pin_ativo(p_pin text, p_id uuid, p_ativo boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins;
begin
  r := estudai_dir_dono(p_pin);
  update estudai_pins set ativo = coalesce(p_ativo, false) where id = p_id and escola_id = r.escola_id and tipo = 'professor';
  return estudai_dir_dados(r.escola_id);
end $$;

create or replace function public.estudai_dir_recado(p_pin text, p_texto text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins; l uuid := gen_random_uuid();
begin
  r := estudai_dir_dono(p_pin);
  if char_length(trim(coalesce(p_texto,''))) = 0 then raise exception 'recado vazio'; end if;
  if (select count(distinct rr.lote) from estudai_turma_recados rr join estudai_turmas t on t.id = rr.turma_id join estudai_pins p on p.id = t.pin_id
      where p.escola_id = r.escola_id and rr.origem = 'direcao' and rr.criado > now() - interval '1 day') >= 20 then raise exception 'muitos recados hoje'; end if;
  insert into estudai_turma_recados (turma_id, texto, origem, lote)
  select t.id, left(trim(p_texto), 600), 'direcao', l from estudai_turmas t join estudai_pins p on p.id = t.pin_id where p.escola_id = r.escola_id;
  return estudai_dir_dados(r.escola_id);
end $$;

create or replace function public.estudai_dir_recado_remover(p_pin text, p_lote uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r estudai_pins;
begin
  r := estudai_dir_dono(p_pin);
  update estudai_turma_recados rr set removido = true from estudai_turmas t join estudai_pins p on p.id = t.pin_id
  where rr.turma_id = t.id and p.escola_id = r.escola_id and rr.lote = p_lote and rr.origem = 'direcao';
  return estudai_dir_dados(r.escola_id);
end $$;

-- ===== professor: recados dizem a origem; professor só apaga os dele =====
create or replace function public.estudai_turma_prof_dados(p_turma uuid) returns jsonb
language sql security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'periodos', (select periodos from estudai_turmas where id = p_turma),
    'nome_periodo', (select nome_periodo from estudai_turmas where id = p_turma),
    'modelo', (select modelo_nota from estudai_turmas where id = p_turma),
    'alunos', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', a.nome) order by lower(a.nome))
                        from estudai_turma_alunos a where a.turma_id = p_turma), '[]'::jsonb),
    'boletim', coalesce((select jsonb_agg(jsonb_build_object('aluno', b.aluno_id, 'materia', b.materia, 'periodo', b.periodo, 'nota', b.nota,
                        'p1', b.p1, 'avg', b.nota_avg, 'pac', b.pac))
                        from estudai_turma_boletim b join estudai_turma_alunos a on a.id = b.aluno_id where a.turma_id = p_turma), '[]'::jsonb),
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado, 'origem', r.origem) order by r.criado desc)
                        from estudai_turma_recados r where r.turma_id = p_turma and not r.removido), '[]'::jsonb)
  )
$$;
create or replace function public.estudai_prof_recado_remover(p_codigo text, p_segredo text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas;
begin
  t := estudai_turma_dono(p_codigo, p_segredo);
  update estudai_turma_recados set removido = true where id = p_id and turma_id = t.id and origem = 'professor';
  return estudai_turma_prof_dados(t.id);
end $$;

-- ===== aluno: recados com origem; gera o código do responsável =====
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
    'periodos', t.periodos, 'nome_periodo', t.nome_periodo, 'modelo', t.modelo_nota,
    'boletim', case when a.id is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('materia', b.materia, 'periodo', b.periodo, 'nota', b.nota,
                'p1', b.p1, 'avg', b.nota_avg, 'pac', b.pac))
                from estudai_turma_boletim b where b.aluno_id = a.id), '[]'::jsonb) end,
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado, 'origem', r.origem) order by r.criado desc)
                from estudai_turma_recados r where r.turma_id = t.id and not r.removido and r.criado > now() - interval '60 days'), '[]'::jsonb)
  );
end $$;

create or replace function public.estudai_aluno_codigo_resp(p_codigo text, p_aluno text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t estudai_turmas; h text; aid uuid; novo text;
begin
  select * into t from estudai_turmas where codigo = upper(regexp_replace(coalesce(p_codigo,''), '[^A-Za-z0-9]', '', 'g'));
  if not found or char_length(regexp_replace(coalesce(p_aluno,''), '[^A-Za-z0-9]', '', 'g')) < 12 then raise exception 'turma nao encontrada'; end if;
  h := estudai_hash(p_aluno || t.codigo);
  select id into aid from estudai_turma_alunos where turma_id = t.id and aluno_hash = h;
  if aid is null then raise exception 'coloque seu nome na turma antes'; end if;
  loop
    novo := estudai_codigo(10);
    exit when not exists (select 1 from estudai_responsaveis where codigo = novo);
  end loop;
  insert into estudai_responsaveis (aluno_id, codigo) values (aid, novo)
  on conflict (aluno_id) do update set codigo = excluded.codigo, criado = now(), ultimo_uso = null;
  return novo;
end $$;

-- ===== responsável: vê o aluno (notas, provas e trabalhos da turma, recados) =====
create or replace function public.estudai_resp_ver(p_resp text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare rr estudai_responsaveis; a estudai_turma_alunos; t estudai_turmas; esc text;
begin
  perform pg_sleep(0.3);
  select * into rr from estudai_responsaveis where codigo = upper(regexp_replace(coalesce(p_resp,''), '[^A-Za-z0-9]', '', 'g'));
  if not found then return null; end if;
  select * into a from estudai_turma_alunos where id = rr.aluno_id;
  select * into t from estudai_turmas where id = a.turma_id;
  select coalesce(e.nome, t.escola) into esc from estudai_pins p left join estudai_escolas e on e.id = p.escola_id where p.id = t.pin_id;
  update estudai_responsaveis set ultimo_uso = now() where id = rr.id;
  return jsonb_build_object(
    'aluno', a.nome, 'turma', t.nome, 'escola', coalesce(esc, t.escola),
    'periodos', t.periodos, 'nome_periodo', t.nome_periodo, 'modelo', t.modelo_nota,
    'boletim', coalesce((select jsonb_agg(jsonb_build_object('materia', b.materia, 'periodo', b.periodo, 'nota', b.nota, 'p1', b.p1, 'avg', b.nota_avg, 'pac', b.pac))
                from estudai_turma_boletim b where b.aluno_id = a.id), '[]'::jsonb),
    'tarefas', coalesce((select jsonb_agg(jsonb_build_object('tipo', x.tipo, 'materia', x.materia, 'titulo', x.titulo, 'data', x.data, 'detalhes', x.detalhes) order by x.data nulls last)
                from estudai_turma_tarefas x where x.turma_id = t.id and not x.removida and (x.data is null or x.data >= current_date - 7)), '[]'::jsonb),
    'recados', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'texto', r.texto, 'criado', r.criado, 'origem', r.origem) order by r.criado desc)
                from estudai_turma_recados r where r.turma_id = t.id and not r.removido and r.criado > now() - interval '60 days'), '[]'::jsonb)
  );
end $$;

revoke all on function public.estudai_escola_id(text), public.estudai_dir_dono(text), public.estudai_dir_dados(uuid),
  public.estudai_turma_prof_dados(uuid) from public, anon, authenticated;
revoke all on function public.estudai_admin_pin_criar(text, text, text, text), public.estudai_dir_ver(text), public.estudai_dir_turma(text, text),
  public.estudai_dir_pin_criar(text, text), public.estudai_dir_pin_ativo(text, uuid, boolean), public.estudai_dir_recado(text, text),
  public.estudai_dir_recado_remover(text, uuid), public.estudai_aluno_codigo_resp(text, text), public.estudai_resp_ver(text) from public;
grant execute on function public.estudai_admin_pin_criar(text, text, text, text), public.estudai_dir_ver(text), public.estudai_dir_turma(text, text),
  public.estudai_dir_pin_criar(text, text), public.estudai_dir_pin_ativo(text, uuid, boolean), public.estudai_dir_recado(text, text),
  public.estudai_dir_recado_remover(text, uuid), public.estudai_aluno_codigo_resp(text, text), public.estudai_resp_ver(text),
  public.estudai_pin_validar(text), public.estudai_turma_criar(text, text, text), public.estudai_admin_pins(text),
  public.estudai_prof_recado_remover(text, text, uuid), public.estudai_aluno_ver(text, text) to anon, authenticated;
