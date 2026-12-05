// Estudaí — servidor MCP (Model Context Protocol) para a Lume e outras IAs lerem os estudos do aluno.
// Endereço: https://<seu-app>.vercel.app/api/mcp   ·   Autorização: "Bearer <chave de conexão>"
// A chave é gerada no app (Minha conta → Conectar com a Lume) e só permite LER o último backup.
// Transporte "Streamable HTTP" sem sessão: cada POST traz uma mensagem JSON-RPC e recebe a resposta em JSON.

const { rpc } = require("./_supabase");

const VERSOES = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const TIPOS = { prova: "Prova", trabalho: "Trabalho", dever: "Dever", apresentacao: "Apresentação", outro: "Outro" };

const FERRAMENTAS = [
  {
    name: "agenda",
    title: "Agenda escolar",
    description: "Provas, trabalhos, deveres e apresentações do aluno: os atrasados e os dos próximos dias, com matéria, data e detalhes.",
    inputSchema: {
      type: "object",
      properties: {
        dias: { type: "integer", minimum: 1, maximum: 120, description: "Quantos dias à frente olhar (padrão 14)." },
        incluir_feitas: { type: "boolean", description: "Incluir as atividades já marcadas como feitas (padrão false)." },
      },
    },
  },
  {
    name: "notas",
    title: "Notas e boletim",
    description: "Notas do aluno por matéria e período (bimestre/trimestre), média exigida pela escola e quanto falta para passar.",
    inputSchema: { type: "object", properties: { materia: { type: "string", description: "Filtrar por uma matéria (opcional)." } } },
  },
  {
    name: "materiais",
    title: "Materiais de estudo",
    description: "Lista os materiais de estudo salvos (resumos, flashcards e simulados), com o id de cada um e a melhor nota no simulado.",
    inputSchema: { type: "object", properties: { materia: { type: "string", description: "Filtrar por matéria (opcional)." } } },
  },
  {
    name: "material",
    title: "Abrir material",
    description: "Abre um material de estudo pelo id (use a ferramenta materiais para achar o id): resumo, flashcards e, se pedir, as questões do simulado.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "id do material" },
        incluir_questoes: { type: "boolean", description: "Incluir as questões do simulado com gabarito (padrão false)." },
      },
      required: ["id"],
    },
  },
  {
    name: "cronograma",
    title: "Cronograma de estudos",
    description: "Rotina do aluno: horário da escola por dia da semana, horários de acordar/dormir, outras atividades e matérias com a dificuldade de cada uma.",
    inputSchema: { type: "object", properties: {} },
  },
].map((f) => ({ ...f, annotations: { readOnlyHint: true, openWorldHint: false } }));

// ---------- utilidades
function hojeRecife() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Recife" }).format(new Date());
}
function diasEntre(a, b) { return Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 86400000); }
function num(v) { const x = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(x) && x >= 0 && x <= 10 ? x : null; }
const r1 = (x) => Math.round(x * 10) / 10;
const igual = (a, b) => String(a || "").localeCompare(String(b || ""), "pt-BR", { sensitivity: "base" }) === 0;
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const DIFICULDADE = ["não estuda", "fácil", "média", "difícil"];

// ---------- ferramentas
function agenda(d, a) {
  const hoje = hojeRecife();
  const limite = Math.min(Math.max(parseInt(a.dias, 10) || 14, 1), 120);
  const lista = (d.tarefas || []).filter((t) => t && (a.incluir_feitas || !t.feito)).map((t) => ({
    tipo: TIPOS[t.tipo] || "Outro",
    materia: t.materia || "",
    titulo: t.titulo || "",
    data: t.data || null,
    faltam_dias: t.data ? diasEntre(hoje, t.data) : null,
    detalhes: t.detalhes || undefined,
    feita: !!t.feito,
    da_turma: !!t.deTurma || undefined,
  }));
  const atrasadas = lista.filter((t) => t.data && t.faltam_dias < 0 && !t.feita).sort((x, y) => x.data.localeCompare(y.data));
  const proximas = lista.filter((t) => t.data && t.faltam_dias >= 0 && t.faltam_dias <= limite).sort((x, y) => x.data.localeCompare(y.data));
  const sem_data = lista.filter((t) => !t.data).slice(0, 20);
  return { hoje, olhando_dias: limite, atrasadas, proximas, sem_data };
}

function notas(d, a) {
  const n = d.notas || {};
  const media = Number(n.media) || 6, periodos = Number(n.periodos) || 4;
  const nomePer = n.nomePer || (periodos === 3 ? "trimestre" : "bimestre");
  const materias = [];
  for (const [m, lista] of Object.entries(n.materias || {})) {
    if (a.materia && !igual(m, a.materia)) continue;
    const vals = (lista || []).slice(0, periodos).map(num);
    const feitas = vals.filter((v) => v != null);
    const extra = (n.extras || {})[m] || {};
    const item = { materia: m, notas: vals.map((v, i) => ({ [`${nomePer} ${i + 1}`]: v })), media_atual: feitas.length ? r1(feitas.reduce((s, v) => s + v, 0) / feitas.length) : null };
    if (num(extra.anual) != null) item.media_anual_boletim = num(extra.anual);
    if (num(extra.final) != null) item.prova_final = num(extra.final);
    const faltam = periodos - feitas.length;
    if (feitas.length && faltam > 0) {
      const precisa = (media * periodos - feitas.reduce((s, v) => s + v, 0)) / faltam;
      item.precisa_por_periodo = precisa <= 0 ? 0 : r1(precisa);
      item.situacao = precisa <= 0 ? "já garantiu a média" : precisa > 10 ? "precisaria de mais de 10: ver recuperação" : `precisa de ${r1(precisa)} em cada ${nomePer} que falta`;
    } else if (feitas.length) item.situacao = item.media_atual >= media ? "aprovado no ano" : "abaixo da média no ano";
    else item.situacao = "sem notas ainda";
    materias.push(item);
  }
  return { serie: n.serie || undefined, ano: n.ano || undefined, media_para_passar: media, periodos, tipo_periodo: nomePer, materias };
}

function materiais(d, a) {
  const tarefas = new Map((d.tarefas || []).map((t) => [t.id, t]));
  return {
    materiais: (d.materiais || []).filter((m) => m && (!a.materia || igual(m.materia, a.materia))).map((m) => {
      const t = m.tarefaId ? tarefas.get(m.tarefaId) : null;
      return {
        id: m.id, titulo: m.titulo, materia: m.materia || "", serie: m.serie || undefined,
        criado: m.criado ? new Date(m.criado).toISOString().slice(0, 10) : undefined,
        topicos_resumo: (m.resumo || []).length, flashcards: (m.flashcards || []).length, questoes: (m.quiz || []).length,
        melhor_nota_simulado: m.melhorNota ?? null,
        para_a_atividade: t ? `${TIPOS[t.tipo] || "Atividade"} de ${t.materia || ""} em ${t.data || "data a definir"}` : undefined,
      };
    }),
  };
}

function material(d, a) {
  const m = (d.materiais || []).find((x) => x && String(x.id) === String(a.id || ""));
  if (!m) throw new Error("Material não encontrado. Use a ferramenta materiais para ver os ids.");
  const out = { id: m.id, titulo: m.titulo, materia: m.materia || "", resumo: m.resumo || [], flashcards: (m.flashcards || []).map((c) => ({ frente: c.frente, verso: c.verso })), melhor_nota_simulado: m.melhorNota ?? null };
  if (a.incluir_questoes) out.questoes = (m.quiz || []).map((q) => ({ pergunta: q.pergunta, opcoes: q.opcoes, correta: q.opcoes?.[q.correta], explicacao: q.explicacao || undefined }));
  else out.questoes = `${(m.quiz || []).length} questões (peça com incluir_questoes=true)`;
  return out;
}

function cronograma(d) {
  const r = d.rotina;
  if (!r) return { aviso: "O aluno ainda não montou o cronograma no app." };
  const escola = [];
  for (let i = 0; i <= 6; i++) { const x = (r.dias || {})[i] || (Array.isArray(r.dias) ? r.dias[i] : null); if (x && x.aula) escola.push({ dia: DIAS[i], de: x.ini, ate: x.fim, aulas: Array.isArray(x.materias) && x.materias.length ? x.materias : undefined }); }
  return {
    acordar: r.acordar, dormir: r.dormir, minutos_por_bloco: r.minutos, fim_de_semana: r.fds,
    escola,
    outras_atividades: (r.atividades || []).map((x) => ({ nome: x.nome || x.titulo, de: x.ini, ate: x.fim, dia: DIAS[x.dia] })),
    materias: Object.entries(r.materias || {}).map(([m, v]) => ({ materia: m, dificuldade: DIFICULDADE[v] || String(v) })),
  };
}

const EXECUTAR = { agenda, notas, materiais, material, cronograma };

// ---------- protocolo
async function tratar(msg, token) {
  const { id, method, params = {} } = msg || {};
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const erro = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return erro(-32600, "Pedido inválido");
  if (id === undefined) return null; // notificação: não tem resposta

  if (method === "initialize") {
    const pedida = params.protocolVersion;
    return ok({
      protocolVersion: VERSOES.includes(pedida) ? pedida : VERSOES[1],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "estudai", title: "EstudAÍ", version: "1.0.0" },
      instructions: "Dados escolares do aluno no EstudAÍ (só leitura). Use agenda para provas e deveres, notas para o boletim, materiais/material para estudar e cronograma para a rotina.",
    });
  }
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: FERRAMENTAS });
  if (method === "tools/call") {
    const f = EXECUTAR[params.name];
    if (!f) return erro(-32602, `Ferramenta desconhecida: ${params.name}`);
    let dados;
    try { dados = await rpc("estudai_conexao_dados", { p_token: token }); }
    catch (e) { return ok({ isError: true, content: [{ type: "text", text: "Não consegui ler o EstudAÍ agora. Tente de novo." }] }); }
    if (!dados) return ok({ isError: true, content: [{ type: "text", text: "Chave de conexão cancelada ou inválida. Gere outra no EstudAÍ (Minha conta → Conectar com a Lume)." }] });
    try {
      const res = f(dados, params.arguments || {});
      res.backup_de = dados.atualizado;
      if (dados.nome) res.aluno = dados.nome;
      return ok({ content: [{ type: "text", text: JSON.stringify(res) }], structuredContent: res });
    } catch (e) {
      return ok({ isError: true, content: [{ type: "text", text: e.message }] });
    }
  }
  return erro(-32601, `Método não suportado: ${method}`);
}

module.exports = async (req, res) => {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "authorization, content-type, accept, mcp-protocol-version, mcp-session-id");
  res.setHeader("access-control-allow-methods", "POST, GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") { res.setHeader("allow", "POST"); return res.status(405).json({ erro: "Use POST (servidor MCP do EstudAÍ)." }); }

  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!/^EA[A-Z0-9]{30}$/i.test(token)) {
    res.setHeader("www-authenticate", 'Bearer realm="estudai"');
    return res.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Falta a chave de conexão do EstudAÍ (Minha conta → Conectar com a Lume)." } });
  }

  let corpo = req.body;
  if (typeof corpo === "string") { try { corpo = JSON.parse(corpo); } catch { return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }); } }

  const lista = Array.isArray(corpo) ? corpo : [corpo];
  const respostas = (await Promise.all(lista.map((m) => tratar(m, token.toUpperCase())))).filter(Boolean);
  if (!respostas.length) return res.status(202).end();
  res.setHeader("content-type", "application/json; charset=utf-8");
  return res.status(200).send(JSON.stringify(Array.isArray(corpo) ? respostas : respostas[0]));
};

module.exports.FERRAMENTAS = FERRAMENTAS;
module.exports.EXECUTAR = EXECUTAR;
