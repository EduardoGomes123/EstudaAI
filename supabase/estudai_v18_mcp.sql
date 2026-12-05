-- Estudaí v18 (05/12/2026) — conexão com a Lume (servidor MCP em api/mcp.js)
-- O aluno gera uma "chave de conexão" (só leitura) a partir do código de recuperação.
-- A chave deixa a Lume LER agenda, notas, materiais e cronograma do último backup. Não muda nada.
-- O código de recuperação nunca sai do aparelho; a chave pode ser cancelada a qualquer hora.

create table if not exists public.estudai_conexoes (
  id uuid primary key default gen_random_uuid(),
  conta_hash text not null references public.estudai_contas(codigo_hash) on delete cascade,
  token_hash text unique not null,
  nome text not null default 'Lume' check (char_length(nome) between 1 and 40),
  criado timestamptz not null default now(),
  usado timestamptz
);
alter table public.estudai_conexoes enable row level security;
revoke all on public.estudai_conexoes from anon, authenticated;
create index if not exists estudai_conexoes_conta on public.estudai_conexoes (conta_hash);

-- Gera uma chave nova (devolve uma vez só; no banco fica só o hash). Máximo de 5 por conta.
create or replace function public.estudai_conexao_criar(p_codigo text, p_nome text default 'Lume') returns text
language plpgsql security definer set search_path = public, extensions as $$
declare h text := estudai_hash(p_codigo); t text;
begin
  perform pg_sleep(0.3);
  if not exists (select 1 from estudai_contas where codigo_hash = h) then raise exception 'Faça o backup antes de conectar.'; end if;
  if (select count(*) from estudai_conexoes where conta_hash = h) >= 5 then raise exception 'Já existem 5 conexões. Desconecte as antigas primeiro.'; end if;
  t := 'EA' || estudai_codigo(30);
  insert into estudai_conexoes (conta_hash, token_hash, nome)
  values (h, estudai_hash(t), coalesce(nullif(left(trim(p_nome), 40), ''), 'Lume'));
  return t;
end $$;

-- Quantas conexões a conta tem (para a tela do app)
create or replace function public.estudai_conexao_lista(p_codigo text) returns jsonb
language sql security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'criado', criado, 'usado', usado) order by criado), '[]'::jsonb)
  from estudai_conexoes where conta_hash = estudai_hash(p_codigo)
$$;

-- Cancela todas as chaves da conta
create or replace function public.estudai_conexao_revogar(p_codigo text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  delete from estudai_conexoes where conta_hash = estudai_hash(p_codigo);
  get diagnostics n = row_count;
  return n;
end $$;

-- Usada pelo servidor MCP: devolve só o que a Lume pode ler
create or replace function public.estudai_conexao_dados(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c record; d jsonb;
begin
  perform pg_sleep(0.2); -- atrapalha quem tenta adivinhar chaves
  select x.id, k.dados, k.atualizado into c
    from estudai_conexoes x join estudai_contas k on k.codigo_hash = x.conta_hash
   where x.token_hash = estudai_hash(p_token);
  if not found then return null; end if;
  update estudai_conexoes set usado = now() where id = c.id and (usado is null or usado < now() - interval '5 minutes');
  d := coalesce(c.dados, '{}'::jsonb);
  return jsonb_build_object(
    'atualizado', c.atualizado,
    'nome', d->'meuNome',
    'tarefas', coalesce(d->'tarefas', '[]'::jsonb),
    'materiais', coalesce(d->'materiais', '[]'::jsonb),
    'rotina', d->'rotina',
    'notas', d->'notas'
  );
end $$;

revoke all on function public.estudai_conexao_criar(text, text), public.estudai_conexao_lista(text),
  public.estudai_conexao_revogar(text), public.estudai_conexao_dados(text) from public;
grant execute on function public.estudai_conexao_criar(text, text), public.estudai_conexao_lista(text),
  public.estudai_conexao_revogar(text), public.estudai_conexao_dados(text) to anon, authenticated;
