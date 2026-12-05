// teste local do servidor MCP do EstudAÍ com Supabase falso
// Rodar: node tests/mcp.test.js
const path = require("path").join(__dirname, "..", "api") + "/";
const sb = require(path + "_supabase.js");
const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Recife" }).format(new Date());
const mais = (n) => new Date(Date.parse(hoje + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const DADOS = { atualizado: "2026-12-05T10:00:00Z", nome: "Edu",
  tarefas: [{ id: "t1", tipo: "prova", materia: "Matemática", titulo: "Prova de funções", data: mais(3), feito: false },
            { id: "t2", tipo: "dever", materia: "História", titulo: "Questionário", data: mais(-2), feito: false },
            { id: "t3", tipo: "trabalho", materia: "Física", titulo: "Maquete", data: mais(40), feito: false },
            { id: "t4", tipo: "dever", materia: "Português", titulo: "Feito", data: mais(1), feito: true }],
  materiais: [{ id: "m1", titulo: "Funções", materia: "Matemática", resumo: ["a", "b"], flashcards: [{ frente: "f", verso: "v" }], quiz: [{ pergunta: "p", opcoes: ["x", "y"], correta: 1 }], melhorNota: 8, tarefaId: "t1" }],
  rotina: { dias: { 1: { aula: true, ini: "07:00", fim: "12:30", materias: ["Matemática"] } }, atividades: [{ nome: "Inglês", dia: 2, ini: "15:00", fim: "16:00" }], acordar: "06:30", dormir: "22:00", minutos: 60, fds: "leve", materias: { "Matemática": 3 } },
  notas: { media: 6, periodos: 4, nomePer: "bimestre", materias: { "Matemática": ["5", "6,5"], "Português": [] } } };
require.cache[require.resolve(path + "_supabase.js")].exports.rpc = async (f, a) => (a.p_token === "EA" + "A".repeat(30) ? DADOS : null);
const h = require(path + "mcp.js");
const assert = require("assert");
function chama(corpo, token = "EA" + "A".repeat(30)) {
  return new Promise((ok) => {
    const res = { headers: {}, code: 0, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
      end() { ok({ code: this.code }); }, json(o) { ok({ code: this.code, body: o }); }, send(t) { ok({ code: this.code, body: JSON.parse(t) }); } };
    h({ method: "POST", headers: { authorization: "Bearer " + token }, body: corpo }, res);
  });
}
(async () => {
  let r = await chama({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(r.body.result.protocolVersion, "2025-06-18");
  r = await chama({ jsonrpc: "2.0", method: "notifications/initialized" }); assert.equal(r.code, 202);
  r = await chama({ jsonrpc: "2.0", id: 2, method: "tools/list" }); assert.equal(r.body.result.tools.length, 5);
  r = await chama({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "agenda", arguments: {} } });
  const ag = r.body.result.structuredContent;
  assert.deepEqual(ag.proximas.map((t) => t.titulo), ["Prova de funções"]); assert.deepEqual(ag.atrasadas.map((t) => t.titulo), ["Questionário"]);
  r = await chama({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "notas", arguments: { materia: "matematica" } } });
  // "matematica" sem acento: localeCompare base ignora acento
  const nm = r.body.result.structuredContent.materias[0]; assert.equal(nm.media_atual, 5.8); assert.equal(nm.precisa_por_periodo, 6.3);
  r = await chama({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "material", arguments: { id: "m1", incluir_questoes: true } } });
  assert.equal(r.body.result.structuredContent.questoes[0].correta, "y");
  r = await chama({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "cronograma", arguments: {} } });
  assert.equal(r.body.result.structuredContent.escola[0].dia, "segunda"); assert.equal(r.body.result.structuredContent.outras_atividades[0].dia, "terça");
  r = await chama({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "materiais", arguments: {} } });
  assert.match(r.body.result.structuredContent.materiais[0].para_a_atividade, /Prova de Matemática/);
  r = await chama({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "agenda", arguments: {} } }, "EA" + "B".repeat(30));
  assert.equal(r.body.result.isError, true);
  r = await chama({ jsonrpc: "2.0", id: 9, method: "tools/list" }, "nada"); assert.equal(r.code, 401);
  console.log("MCP EstudAÍ: todos os testes passaram");
})().catch((e) => { console.error(e); process.exit(1); });
