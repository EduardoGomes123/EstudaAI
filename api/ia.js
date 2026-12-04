// Estudaí — função da IA (Vercel Serverless Function).
// Recebe fotos do app e devolve JSON com tarefas (modo "agenda")
// ou material de estudo (modo "estudo"), usando a camada grátis do Gemini.
//
// Variáveis de ambiente (Vercel > Project > Settings > Environment Variables):
//   GEMINI_API_KEY  -> obrigatória (pegue grátis em aistudio.google.com)
//   GEMINI_MODEL    -> opcional; sem ela usa gemini-flash-latest (igual ao ResumAI)

const { sortearQuestoes } = require("./_enem");
const { limparTudo } = require("./_texto");

const REGRA_TEXTO = `Regra de escrita: NÃO use LaTeX, cifrões ($) nem barras invertidas para fórmulas. Escreva fórmulas em texto simples com símbolos Unicode: × ÷ · ² ³ √ π ≤ ≥ ≠ ≈ ° Δ (ex.: "S = (n − 2) × 180°", "x² − 5x + 6 = 0", "1/2"). Use "R$" só para dinheiro.

Regra de estilo para os textos que você escrever (resumo, explicações, dicas, comentários da correção). Não vale para o que você copia ou transcreve da foto.
- Não use emoji.
- Escreva como um bom professor fala na sala: frases diretas, começando por quem faz o quê, com palavras do dia a dia. Termo técnico só quando o conteúdo pede, e explicado.
- Cada frase traz uma informação nova. Não repita a mesma ideia com outras palavras, nem feche com uma frase que resume o que acabou de dizer.
- Nada de abertura ou fechamento genérico: "É importante destacar que", "Vale ressaltar", "Neste resumo vamos ver", "Em resumo", "Com isso você está pronto!".
- Sem exagero: evite "fundamental", "crucial", "essencial", "incrível", "fascinante", "revolucionou", "marcou uma nova era", a não ser que o caderno diga isso.
- Troque o vago pelo concreto: nome, data, número, fórmula ou um exemplo do próprio conteúdo. Se o dado não está no conteúdo e você não tem certeza dele, não invente.
- Não use travessão (—). Use vírgula, dois-pontos ou ponto final.
- Evite a fórmula "não é X, é Y" e listas de três adjetivos seguidos. Varie o tamanho das frases.`;

// Mesmos apelidos usados no ResumAI: o Google mantém apontando para o modelo mais recente.
const MODELOS_RESERVA = ["gemini-flash-latest", "gemini-flash-lite-latest"];
const MAX_FOTOS = 6;
const MAX_BYTES_TOTAL = 4_000_000; // limite do corpo das funções Vercel é 4,5 MB

// Série/ano escolhido pelo aluno: ajusta o nível do material
function textoSerie(serie) {
  const s = String(serie || "").trim().slice(0, 40);
  return s ? `\nSérie/ano do aluno: ${s}. Ajuste a linguagem, a profundidade e a dificuldade das perguntas para essa série. Não cobre conteúdo de séries mais avançadas.` : "";
}

// As fotos são só a fonte do conteúdo: nenhuma pergunta pode depender delas
const REGRA_SEM_FOTO = `- As perguntas, flashcards e questões NÃO podem falar das fotos enviadas nem depender delas. Proibido: "na foto", "na imagem", "na figura", "no desenho", "no caderno", "na página", "no texto acima", "de acordo com o esquema", "o que mostra a ilustração". Cada pergunta precisa fazer sentido sozinha, para quem nunca viu as fotos, cobrando o CONTEÚDO do assunto.
- Também não pergunte sobre coisas que só aparecem na foto (cor da caneta, letra, desenho, nome do aluno, número da página).`;

const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

function promptAgenda(hoje) {
  const d = new Date(hoje + "T12:00:00");
  const dia = DIAS[d.getDay()];
  return `Você lê fotos de quadro, agenda escolar, caderno ou bilhete de um estudante brasileiro (ensino fundamental ou médio).
Hoje é ${hoje} (${dia}).

Tarefa: extraia TODAS as atividades escolares com prazo que aparecem na imagem: provas, testes, trabalhos, deveres de casa, apresentações, seminários, entregas, leituras, passeios que exigem algo.

Regras:
- Converta datas para o formato AAAA-MM-DD. Datas como "12/03" são dia/mês. "Próxima quinta", "amanhã", "semana que vem" devem ser calculadas a partir de hoje. Sempre escolha a data futura mais próxima.
- Se não houver data, use null.
- "tipo" deve ser exatamente um destes: "prova", "trabalho", "dever", "apresentacao", "outro".
- "materia": a disciplina (ex.: Matemática, Português, História). Se não souber, use "".
- "titulo": frase curta do que é (ex.: "Prova do capítulo 4 - frações").
- "detalhes": páginas, exercícios, conteúdo, material necessário. Pode ser "".
- Não invente nada que não esteja na imagem.
- Se a imagem não tiver conteúdo escolar ou estiver ilegível, retorne a lista vazia e explique em "aviso".

Responda SOMENTE com JSON neste formato:
{"tarefas":[{"tipo":"prova","materia":"","titulo":"","data":"AAAA-MM-DD","detalhes":""}],"aviso":""}`;
}

function promptHorario() {
  return `Você lê a foto do horário de aulas (grade horária) de um estudante brasileiro do ensino fundamental ou médio.

Para cada dia da semana que aparece, extraia:
- "inicio": horário de início da primeira aula (HH:MM, 24h)
- "fim": horário de término da última aula (HH:MM, 24h)
- "materias": as matérias do dia, sem repetir, na ordem em que aparecem

Use nomes padronizados: Matemática, Português, Redação, Ciências, Física, Química, Biologia, História, Geografia, Inglês, Espanhol, Artes, Educação Física, Filosofia, Sociologia, Ensino Religioso. Ignore intervalo/recreio.
Se os horários não aparecerem, use null. Não invente.
Chaves dos dias: "seg", "ter", "qua", "qui", "sex", "sab". Omita os dias sem aula.
Se a imagem não for um horário escolar, responda {"dias":{},"aviso":"explicação curta"}.

Responda SOMENTE com JSON neste formato:
{"dias":{"seg":{"inicio":"07:00","fim":"12:20","materias":["Matemática","Português"]}},"aviso":""}`;
}

function promptDuvida({ pergunta, simples, serie }) {
  return `Você é um professor particular paciente de um estudante brasileiro do ensino fundamental ou médio (11 a 17 anos).
O aluno travou num exercício${pergunta ? " e escreveu" : ""}.${pergunta ? `\nO que o aluno escreveu: """${pergunta}"""` : ""}${textoSerie(serie)}
${simples ? "IMPORTANTE: o aluno já viu uma explicação e NÃO entendeu. Explique de um jeito AINDA MAIS SIMPLES, com passos menores, palavras do dia a dia e um exemplo concreto (dinheiro, comida, jogo, futebol).\n" : ""}
Objetivo: fazer o aluno APRENDER a resolver, não só entregar a resposta. Guie passo a passo.

Regras:
- Se houver vários exercícios na foto, resolva só o primeiro (ou o que estiver marcado/circulado) e diga isso em "aviso".
- "enunciado": reescreva o exercício de forma curta e clara.
- "passos": de 2 a 6 passos. Em cada passo:
  - "pergunta": uma pergunta curta que faz o aluno pensar no que fazer agora (ex.: "O que precisamos descobrir primeiro?").
  - "dica": uma dica curta que ajuda sem entregar o passo.
  - "explicacao": o passo feito, com a conta ou o raciocínio, em linguagem simples (até 3 frases).
- "resposta": a resposta final, curta.
- "conceito": a ideia principal para lembrar em outros exercícios (1 ou 2 frases).
- "parecidas": exatamente 3 exercícios PARECIDOS (mesmo conceito, números/contexto diferentes), de múltipla escolha com 4 opções, com "correta" (índice 0 a 3) e "explicacao" curta.
- Se for redação, interpretação de texto ou pergunta aberta, adapte: os passos mostram como pensar e montar a resposta.
- Se a imagem não tiver exercício escolar, estiver ilegível ou pedir algo impróprio, deixe "passos" vazio e explique em "aviso".
- Nunca invente dados que não estão no exercício.
- Os 3 exercícios "parecidas" NÃO podem citar a foto, figura ou imagem: escreva cada um completo, com todos os dados no próprio enunciado.

Responda SOMENTE com JSON neste formato:
{"materia":"","enunciado":"","passos":[{"pergunta":"","dica":"","explicacao":""}],"resposta":"","conceito":"","parecidas":[{"pergunta":"","opcoes":["","","",""],"correta":0,"explicacao":""}],"aviso":""}`;
}

function promptBoletim() {
  const ano = new Date().getFullYear();
  return `Você lê a foto do boletim escolar de um estudante brasileiro (ensino fundamental ou médio).

PASSO 1 — Cabeçalho do boletim:
- "ano": o ANO LETIVO escrito no boletim (ex.: "Ano letivo: ${ano}", "Ano: ${ano}", "Exercício ${ano}", "${ano}" no título). Número com 4 dígitos. Se não estiver escrito, null.
- "serie": a série/ano escolar (ex.: "8º ano", "1ª série EM", "9º ano B"). Se não estiver escrito, null.
- NÃO copie nome do aluno, matrícula, CPF, endereço ou nome dos pais.

PASSO 2 — Colunas de períodos. O ano pode estar dividido em:
- bimestres (1º Bim, 2º Bim, B1, B2...), trimestres (1º Tri, T1...), UNIDADES (I Unidade, II Unidade, III Unidade, IV Unidade, 1ª Unid., U1...), etapas, ciclos, períodos, avaliações (AV1, AV2...).
- Conte quantas colunas de período existem: "periodos" = 4 (quatro bimestres/unidades/etapas) ou 3 (três trimestres/unidades/etapas).
- "nome_periodo": como o boletim chama ("bimestre", "trimestre", "unidade" ou "etapa").

PASSO 3 — Notas de cada disciplina, na ordem dos períodos (1º, 2º, 3º, 4º):
- Leia o boletim do ano todo: todas as colunas de período, não só a primeira.
- Se cada período tem subcolunas (nota, faltas, recuperação), pegue a NOTA do período. Se houver recuperação do período com nota maior, use a maior.
- Escala de 0 a 10. Se o boletim usa 0 a 100, divida por 10. Vírgula vira ponto (7,5 → 7.5). Conceitos (A, B, C...) → null.
- Período sem nota ainda (vazio, traço, "--"): null. Nunca invente notas.
- "media_anual": a média do ano daquela disciplina, se estiver escrita (coluna "Média Anual", "MA", "Média", "M.A.", "Média das unidades"). Se não estiver escrita, null (não calcule).
- "final": a nota da recuperação final / prova final / média final depois da recuperação, se estiver escrita ("Rec. Final", "PF", "Média Final", "MF"). Se não houver, null.
- Ignore faltas, frequência, conselho de classe e resultado.
- "media": a média mínima para aprovação, se estiver escrita (ex.: "média 6,0"); senão null.
- Use nomes padronizados: Matemática, Português, Redação, Ciências, Física, Química, Biologia, História, Geografia, Inglês, Espanhol, Artes, Educação Física, Filosofia, Sociologia, Ensino Religioso. "Língua Portuguesa" = Português; "Língua Inglesa" = Inglês; "Arte" = Artes.

Se a imagem não for um boletim ou estiver ilegível, responda {"materias":[],"aviso":"explicação curta"}.

Responda SOMENTE com JSON neste formato:
{"ano":${ano},"serie":"8º ano","periodos":4,"nome_periodo":"unidade","media":null,"materias":[{"materia":"Matemática","notas":[7.5,8,null,null],"media_anual":null,"final":null}],"aviso":""}`;
}

function promptTranscrever(dicas, recortes) {
  const lista = (Array.isArray(dicas) ? dicas : []).slice(0, 40)
    .map((d) => d && typeof d.l === "string" && typeof d.c === "string" ? `"${d.l.slice(0, 30)}" → "${d.c.slice(0, 30)}"` : null).filter(Boolean);
  return `Você é especialista em ler letra à mão de estudantes brasileiros (11 a 18 anos), em letra cursiva ou de forma, muitas vezes apressada.
As fotos são as páginas de uma redação escrita à mão, em português. Transcreva o texto.

Como ler bem:
- Leia linha por linha, com calma. Use o sentido da frase e do parágrafo para decifrar letras parecidas (a/o, n/u, m/n/rn, e/c, r/v, l/t/f, i/e, s/r, g/q, cl/d) e palavras incompletas.
- Junte as linhas de um mesmo parágrafo. Palavra dividida com hífen no fim da linha: junte.
- Parágrafo novo (recuo ou linha nova começando com espaço): separe com uma linha em branco.
- Ignore palavras riscadas, números das linhas, margens e o cabeçalho da folha (nome, turma, data, escola).
- Se houver título, coloque em "titulo" e não repita no texto.
- Copie EXATAMENTE o que o aluno escreveu, inclusive erros de ortografia, acento, crase e pontuação. NÃO corrija nada: os erros serão avaliados depois.
- Quando não tiver certeza de uma palavra, escreva seu melhor palpite no texto e coloque essa palavra em "duvidas" (no máximo 15), com um trecho curto em volta.
- Páginas em várias fotos: siga a ordem das fotos.${recortes ? `
- Cada página vem em duas partes ampliadas: a METADE DE CIMA e a METADE DE BAIXO (ou esquerda e direita), que se sobrepõem um pouco no meio. Leia a de cima e continue na de baixo, sem repetir as linhas que aparecem nas duas.` : ""}
${lista.length ? `
Este aluno já corrigiu leituras suas antes. Palavras da letra dele que você leu errado (como leu → o certo): ${lista.join("; ")}. Fique atento a essas palavras e aos mesmos formatos de letra.
` : ""}
Se não for uma redação ou estiver ilegível, deixe "texto" vazio e explique em "aviso".

Responda SOMENTE com JSON:
{"titulo":"","texto":"","duvidas":[{"palavra":"","trecho":""}],"legibilidade":"boa","aviso":""}
("legibilidade": "boa", "media" ou "ruim")`;
}

function promptRedacao({ tema, tipo, texto }) {
  const enem = tipo !== "escola";
  return `Você é um corretor de redação experiente e gentil, que ajuda estudantes brasileiros (11 a 18 anos) a escrever melhor.
${texto ? `A redação do aluno está no texto abaixo.\nREDAÇÃO:\n"""${texto}"""` : "A redação do aluno está nas fotos (pode ser manuscrita). Leia com atenção."}
${tema ? `Tema proposto: ${tema}` : "O tema não foi informado: deduza pelo texto."}

${enem
  ? `Corrija como no ENEM (texto dissertativo-argumentativo), dando de 0 a 200 em cada competência, só em múltiplos de 40:
C1 Domínio da norma padrão da língua escrita; C2 Compreender a proposta e aplicar conceitos de várias áreas, dentro do tipo dissertativo-argumentativo; C3 Selecionar, relacionar, organizar e interpretar informações e argumentos; C4 Mecanismos linguísticos de coesão; C5 Proposta de intervenção (agente, ação, meio/modo, finalidade e detalhamento) respeitando os direitos humanos.
"nota_total" é a soma (0 a 1000).

Use a grade oficial do INEP para cada competência:
- C1: 200 = no máximo 1 desvio leve e excelente estrutura sintática; 160 = poucos desvios; 120 = alguns desvios e estrutura regular; 80 = muitos desvios; 40 = desvios graves e frequentes; 0 = desconhecimento da norma. Conte os desvios de verdade (ortografia, acentuação, crase, concordância, regência, pontuação) antes de dar a nota.
- C2: 200 = tema completo, repertório sociocultural legitimado, pertinente e produtivo, e estrutura dissertativa excelente (introdução, desenvolvimento e conclusão); 160 = repertório pertinente mas pouco produtivo; 120 = repertório baseado só nos textos motivadores ou abordagem previsível; 80 = tangencia o tema ou estrutura falha; 40 = tangência + traços de outro tipo textual; 0 = fuga ao tema ou não é dissertativo-argumentativo.
- C3: 200 = projeto de texto estratégico, argumentos desenvolvidos e autorais; 160 = projeto claro com poucas falhas de desenvolvimento; 120 = argumentos previsíveis ou pouco desenvolvidos; 80 = desorganizado ou contraditório; 40 = pouco relacionado ao tema; 0 = sem defesa de ponto de vista.
- C4: 200 = conectivos variados entre e dentro dos parágrafos, quase sem repetição ou inadequação; 160 = poucas inadequações; 120 = coesão regular; 80 = insuficiente; 40 = precária; 0 = ausente.
- C5: 200 = proposta completa com os 5 elementos (agente, ação, meio/modo, finalidade, detalhamento) ligada ao tema; 160 = 4 elementos; 120 = 3; 80 = 2; 40 = 1 ou proposta vaga; 0 = sem proposta ou desrespeita os direitos humanos.
Antes de dar cada nota, encontre no texto a evidência. Não dê notas medianas por padrão: use toda a escala quando o texto justificar. Seja consistente: o mesmo texto deve receber a mesma nota.`
  : `Corrija como uma redação escolar do ensino fundamental, dando de 0 a 2 em cada critério (pode usar 0,5):
C1 Ortografia e gramática; C2 Seguiu o tema e o tipo de texto; C3 Organização (introdução, desenvolvimento, conclusão e parágrafos); C4 Ligação entre as ideias (coesão); C5 Argumentos, exemplos e criatividade.
"nota_total" é a soma (0 a 10).`}

Regras:
- Seja honesto, mas encorajador. Linguagem simples, falando com o aluno ("você").
- Em cada competência: "comentario" (o que aconteceu, 1–2 frases, SEMPRE citando um trecho curto da redação entre aspas como prova) e "como_melhorar" (uma ação concreta, ligada a esse texto, não um conselho genérico). Na C5, diga quais dos 5 elementos apareceram e quais faltaram.
- "erros": até 8 erros de português reais que aparecem no texto, cada um com "trecho" (copiado exatamente como está) e "correcao". Confira cada um: não aponte como erro algo que está certo.
- "reescrita": pegue UM trecho fraco (até 2 frases) e mostre como ficaria melhor. NÃO reescreva a redação inteira.
- Se o texto estiver ilegível, for muito curto (menos de 5 linhas) ou não for uma redação, deixe "competencias" vazio e explique em "aviso".
- Nunca invente trechos que não estão no texto.

Responda SOMENTE com JSON neste formato:
{"tema":"","nota_total":0,"escala":"${enem ? "enem" : "escola"}","competencias":[{"n":1,"nome":"","nota":0,"comentario":"","como_melhorar":""}],"pontos_fortes":["",""],"erros":[{"trecho":"","correcao":""}],"reescrita":{"antes":"","depois":""},"aviso":""}`;
}

function promptEstudo({ materia, assunto, serie }) {
  return `Você é um professor particular paciente que ajuda um estudante brasileiro do ensino fundamental ou médio a estudar para a prova.
As fotos são páginas do caderno ou do livro dele.${materia ? `\nMatéria: ${materia}.` : ""}${assunto ? `\nA prova/atividade é: ${assunto}.` : ""}${textoSerie(serie)}

Crie um material de estudo em português do Brasil, com linguagem simples e direta, baseado no conteúdo das fotos. Você pode completar com explicações básicas CORRETAS do mesmo assunto, mas não fuja do tema.

Responda SOMENTE com JSON neste formato:
{
 "titulo": "título curto do assunto",
 "materia": "disciplina",
 "resumo": ["8 a 12 tópicos curtos, cada um com 1 ou 2 frases, do mais importante para o menos importante"],
 "flashcards": [{"frente":"pergunta ou termo","verso":"resposta curta"}],
 "quiz": [{"pergunta":"","opcoes":["","","",""],"correta":0,"explicacao":"por que essa é a certa, em 1 ou 2 frases"}],
 "mapa": {"centro":"tema central em até 4 palavras","foto":"termo de busca na Wikipédia ou vazio","macete":"frase curta para memorizar","ramos":[{"titulo":"ideia principal em até 4 palavras","foto":"termo ou vazio","dado":{"valor":"número, data ou fórmula curta","rotulo":"o que significa, até 5 palavras"},"itens":[{"texto":"detalhe curto em até 7 palavras"}]}]}
}
- Faça de 10 a 15 flashcards e de 8 a 10 perguntas no quiz.
- No mapa mental, faça de 4 a 6 ramos, cada um com 2 a 4 itens curtos. Use palavras-chave, não frases longas.
- O mapa mental é um infográfico para ajudar a memorizar:
  - "foto": só para coisas concretas que existem em foto (pessoa histórica, lugar, animal, planta, objeto, fenômeno natural, obra de arte). Escreva o termo como o título do artigo da Wikipédia em português (ex.: "Revolução Francesa", "Mitocôndria"). Para assuntos abstratos (como contas de matemática), use "". No máximo 3 ramos com foto.
  - "dado": um número, data, porcentagem ou fórmula importante do conteúdo, com um rótulo curto. Se o ramo não tiver, use null. Não invente números.
  - "macete": uma frase curta e esperta (rima, sigla ou associação) para lembrar o assunto.
- No quiz, sempre 4 opções, só uma certa, com "correta" sendo o índice (0 a 3). Varie a posição da resposta certa.
${REGRA_SEM_FOTO}
- Se as fotos estiverem ilegíveis ou não forem de conteúdo escolar, responda {"erro":"explicação curta"}.`;
}

// Prova corrigida: o que o aluno errou, por quê, no que focar e questões novas nos pontos fracos
function promptProva({ materia, serie }) {
  return `Você é um professor experiente do ensino fundamental e médio no Brasil. O aluno mandou fotos de uma PROVA JÁ CORRIGIDA${materia ? ` de ${materia}` : ""}.
Leia as questões, as respostas do aluno e as marcas de correção (certo, errado, meio certo, nota escrita pelo professor).${textoSerie(serie)}
Responda SOMENTE com JSON válido neste formato:
{
  "titulo": "Prova de <matéria>: <assunto principal>",
  "materia": "nome da matéria",
  "nota": "a nota escrita na prova, como aparece (ex.: 7,5/10), ou vazio se não aparecer",
  "acertos": ["assuntos que o aluno acertou, curtos"],
  "erros": [{"questao": "número ou começo da questão", "assunto": "assunto da questão", "o_que_errou": "o que exatamente ele fez de errado, citando a resposta dele", "como_acertar": "o caminho certo em 1 a 3 frases"}],
  "focos": [{"assunto": "assunto para estudar", "por_que": "qual erro da prova mostra isso", "como_estudar": "um jeito concreto de treinar, em 1 frase"}],
  "resumo": ["de 5 a 8 tópicos curtos com o que revisar, do mais importante para o menos"],
  "flashcards": [{"frente": "pergunta ou termo", "verso": "resposta curta"}],
  "quiz": [{"pergunta": "", "opcoes": ["", "", "", ""], "correta": 0, "explicacao": "por que essa é a certa, em 1 ou 2 frases"}],
  "aviso": "vazio, ou uma frase se a foto estiver ilegível ou não for uma prova corrigida"
}
Regras:
- Liste em "erros" todas as questões erradas ou meio certas que der para ler. Se não houver correção na foto, avalie você mesmo as respostas e diga isso no "aviso".
- "focos": de 2 a 4, do assunto que mais pesou na nota para o que menos pesou. Baseie cada um num erro real da prova.
- "quiz": de 8 a 10 questões NOVAS, parecidas com as que ele errou (mesmo assunto e nível), nunca cópia das questões da prova. Sempre 4 opções, só uma certa, "correta" é o índice de 0 a 3, e varie a posição da certa.
- "flashcards": de 6 a 10, só dos assuntos em que ele errou.
- Fale com o aluno usando "você". Não invente questões que não estão na foto.
${REGRA_SEM_FOTO.replace(/perguntas, flashcards e questões/, 'questões do "quiz" e os "flashcards"')}`;
}
function promptProvaMais({ materia, focos, erros, serie }) {
  return `Você é um professor do ensino fundamental e médio no Brasil. Um aluno fez uma prova${materia ? ` de ${materia}` : ""} e errou nestes assuntos:
${focos.map((f) => `- ${f}`).join("\n")}
${erros.length ? `Erros que ele cometeu:\n${erros.map((e) => `- ${e}`).join("\n")}` : ""}
${textoSerie(serie).trim()}
Crie 8 questões NOVAS de múltipla escolha para ele treinar exatamente esses pontos, do mais fácil para o mais difícil.
Responda SOMENTE com JSON válido: {"quiz": [{"pergunta": "", "opcoes": ["", "", "", ""], "correta": 0, "explicacao": "por que essa é a certa, em 1 ou 2 frases"}]}
Sempre 4 opções, só uma certa, "correta" é o índice de 0 a 3, e varie a posição da certa.
Cada questão traz todos os dados no próprio enunciado: não fale de foto, figura, imagem ou da prova original.`;
}

function promptMapa({ titulo, texto }) {
  return `Você cria mapas mentais para estudantes brasileiros do ensino fundamental e médio.
Assunto: ${titulo || "conteúdo de estudo"}.

Com base no resumo abaixo, monte um mapa mental claro, com palavras-chave curtas.

RESUMO:
${texto}

Regras:
- "centro": o tema central, em até 4 palavras.
- De 4 a 6 "ramos", cada um com "titulo" (até 4 palavras) e de 2 a 4 "itens" (até 7 palavras cada).
- Não invente conteúdo fora do resumo.
- O mapa mental é um infográfico para ajudar a memorizar:
  - "foto": só para coisas concretas que existem em foto (pessoa histórica, lugar, animal, planta, objeto, fenômeno natural, obra de arte). Escreva o termo como o título do artigo da Wikipédia em português (ex.: "Revolução Francesa", "Mitocôndria"). Para assuntos abstratos (como contas de matemática), use "". No máximo 3 ramos com foto.
  - "dado": um número, data, porcentagem ou fórmula importante do conteúdo, com um rótulo curto. Se o ramo não tiver, use null. Não invente números.
  - "macete": uma frase curta e esperta (rima, sigla ou associação) para lembrar o assunto.

Responda SOMENTE com JSON neste formato:
{"mapa":{"centro":"tema central em até 4 palavras","foto":"termo de busca na Wikipédia ou vazio","macete":"frase curta para memorizar","ramos":[{"titulo":"ideia principal em até 4 palavras","foto":"termo ou vazio","dado":{"valor":"número, data ou fórmula curta","rotulo":"o que significa, até 5 palavras"},"itens":[{"texto":"detalhe curto em até 7 palavras"}]}]}}`;
}

const PROVAS = {
  enem: "ENEM (Exame Nacional do Ensino Médio): questões contextualizadas, com texto-base, gráfico descrito, tabela ou situação do cotidiano, interdisciplinares, cobrando interpretação e competências da Matriz de Referência do ENEM. 5 alternativas (A a E).",
  obmep: "OBMEP (Olimpíada Brasileira de Matemática das Escolas Públicas), 1ª fase: raciocínio lógico, contagem, aritmética, geometria plana e problemas com enunciado criativo. 5 alternativas.",
  obm: "OBM (Olimpíada Brasileira de Matemática): problemas mais desafiadores de teoria dos números, combinatória, álgebra e geometria, que exigem estratégia. 5 alternativas.",
  canguru: "Canguru de Matemática: questões curtas, lúdicas e visuais (descreva a figura em texto quando precisar), de lógica e matemática, com dificuldade crescente (3, 4 e 5 pontos). 5 alternativas.",
  oba: "OBA (Olimpíada Brasileira de Astronomia e Astronáutica): Sistema Solar, movimentos da Terra e da Lua, estações, constelações, foguetes e astronáutica. 4 ou 5 alternativas.",
  obf: "OBF (Olimpíada Brasileira de Física): cinemática, dinâmica, energia, termologia, óptica e eletricidade, com situações do dia a dia e cálculos. 5 alternativas.",
  obq: "OBQ (Olimpíada Brasileira de Química): estrutura atômica, tabela periódica, ligações, reações, estequiometria e soluções. 5 alternativas.",
  obb: "OBB (Olimpíada Brasileira de Biologia): citologia, genética, evolução, ecologia, fisiologia humana e botânica. 5 alternativas.",
  obr: "OBR (Olimpíada Brasileira de Robótica), modalidade teórica: lógica, sensores, motores, circuitos simples, programação em blocos e algoritmos. 4 ou 5 alternativas.",
  obl: "OBL (Olimpíada Brasileira de Linguística): problemas autossuficientes de lógica linguística, em que o aluno descobre regras de uma língua desconhecida (dada no enunciado) a partir de exemplos. 4 ou 5 alternativas.",
  onhb: "ONHB (Olimpíada Nacional em História do Brasil): interpretação de documentos históricos, imagens descritas e textos de época sobre a História do Brasil. 4 alternativas.",
  olp: "OLP / Olimpíada de Língua Portuguesa: interpretação de texto, gêneros textuais, coesão, coerência e uso da língua. 4 ou 5 alternativas.",
  obi: "OBI (Olimpíada Brasileira de Informática), modalidade iniciação: lógica, padrões, sequências e raciocínio computacional sem programar. 5 alternativas.",
};

function promptBanco({ prova, area, serie, assunto, quantidade }) {
  return `Você é um professor brasileiro especialista em preparar estudantes para provas e olimpíadas.
Prova: ${PROVAS[prova]}
${area ? `Área/matéria: ${area}.` : ""}${serie ? `\nSérie do estudante: ${serie}.` : ""}${assunto ? `\nAssunto pedido: ${assunto}.` : ""}

Crie ${quantidade} questões INÉDITAS no mesmo estilo, formato e nível de dificuldade dessa prova. Não copie questões reais de provas anteriores; crie questões parecidas.
- Varie os assuntos e a dificuldade (fácil, média e difícil).
- Só uma alternativa correta, com "correta" sendo o índice dela. Varie a posição da resposta certa.
- Todas as contas e fatos precisam estar CORRETOS. Confira cada questão antes de responder.
- Se precisar de figura, descreva-a em palavras no enunciado.
- A explicação deve mostrar o raciocínio passo a passo em 1 a 4 frases.
- Em "resumo", dê de 4 a 6 dicas práticas para ir bem nessa prova.

Responda SOMENTE com JSON neste formato:
{"titulo":"título curto do banco de questões","materia":"disciplina principal","resumo":["dica"],"flashcards":[],"quiz":[{"pergunta":"","opcoes":["","","","",""],"correta":0,"explicacao":""}]}`;
}

let res_;
function resposta(status, obj) {
  res_.status(status).setHeader("content-type", "application/json; charset=utf-8");
  res_.send(JSON.stringify(obj));
}

function extrairJSON(texto) {
  if (!texto) return null;
  const limpo = texto.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try { return JSON.parse(limpo); } catch {}
  const ini = limpo.indexOf("{");
  const fim = limpo.lastIndexOf("}");
  if (ini >= 0 && fim > ini) {
    try { return JSON.parse(limpo.slice(ini, fim + 1)); } catch {}
  }
  return null;
}

// Modos em que a IA não precisa "pensar" muito: responde bem mais rápido
// (a correção da redação pensa normal: precisa de raciocínio para dar a nota certa)
const PENSAR_POUCO = new Set(["boletim", "agenda", "horario"]);

// Ajustes por modo: "rapido" pensa pouco; "leitura" usa alta resolução e pensa mais (letra à mão)
async function chamarGemini(chave, modelo, partes, rapido, leitura) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`;
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": chave },
    body: JSON.stringify({
      contents: [{ role: "user", parts: partes }],
      generationConfig: leitura
        ? { responseMimeType: "application/json", mediaResolution: "MEDIA_RESOLUTION_HIGH", ...(leitura === "ajustes" ? { thinkingConfig: { thinkingLevel: "low" } } : {}) }
        : { responseMimeType: "application/json", temperature: 0.3, ...(rapido ? { thinkingConfig: { thinkingLevel: "low" } } : {}) },
    }),
  });
  const corpo = await r.json().catch(() => ({}));
  return { status: r.status, corpo };
}

module.exports = async (req, res) => {
  res_ = res;
  if (req.method !== "POST") return resposta(405, { erro: "Use POST." });

  const chave = process.env.GEMINI_API_KEY;

  let dados = req.body;
  if (typeof dados === "string") { try { dados = JSON.parse(dados); } catch { return resposta(400, { erro: "Pedido inválido." }); } }

  const { modo, fotos, hoje, materia, assunto } = dados || {};
  if (!["agenda", "estudo", "horario", "mapa", "banco", "enem", "duvida", "redacao", "boletim", "transcrever", "prova", "prova_mais"].includes(modo)) return resposta(400, { erro: "Modo inválido." });

  // Questões oficiais do ENEM funcionam mesmo sem a chave (só ficam sem explicação da IA)
  if (modo === "enem") {
    try { return await modoEnem(chave, dados); }
    catch (e) { return resposta(502, { erro: "Não consegui buscar questões do ENEM agora. Tente de novo." }); }
  }

  if (!chave) return resposta(500, { erro: "A chave GEMINI_API_KEY não foi configurada na Vercel." });

  if (modo === "banco") {
    const prova = String(dados.prova || "");
    if (!PROVAS[prova]) return resposta(400, { erro: "Escolha a prova ou olimpíada." });
    if (prova === "enem" && dados.area_id) {
      const r = await bancoEnemParecido(chave, { ...dados, area: dados.area_id });
      if (r && r.erro) return resposta(r.status || 502, { erro: r.erro });
      if (r) return resposta(200, r);
    }
    const quantidade = Math.min(15, Math.max(5, parseInt(dados.quantidade, 10) || 10));
    const texto = promptBanco({
      prova, quantidade,
      area: String(dados.area || "").slice(0, 60),
      serie: String(dados.serie || "").slice(0, 40),
      assunto: String(dados.assunto || "").slice(0, 120),
    });
    return responderComIA(chave, [{ text: texto }], modo);
  }

  if (modo === "mapa") {
    const texto = String(dados.texto || "").slice(0, 8000).trim();
    if (!texto) return resposta(400, { erro: "Envie o resumo para montar o mapa." });
    return responderComIA(chave, [{ text: promptMapa({ titulo: String(dados.titulo || "").slice(0, 100), texto }) }], modo);
  }

  if (modo === "boletim") {
    const f = Array.isArray(fotos) ? fotos[0] : null;
    if (!f || typeof f.data !== "string" || !/^image\/(jpeg|png|webp)$/.test(f.mime || "")) return resposta(400, { erro: "Tire uma foto do boletim." });
    if (f.data.length > MAX_BYTES_TOTAL) return resposta(413, { erro: "A foto ficou grande demais." });
    return responderComIA(chave, [{ text: promptBoletim() }, { inline_data: { mime_type: f.mime, data: f.data } }], modo);
  }

  if (modo === "transcrever") {
    const lista = Array.isArray(fotos) ? fotos.slice(0, 9) : [];
    if (!lista.length) return resposta(400, { erro: "Tire foto da redação." });
    let soma = 0;
    for (const f of lista) {
      if (!f || typeof f.data !== "string" || !/^image\/(jpeg|png|webp)$/.test(f.mime || "")) return resposta(400, { erro: "Formato de foto inválido." });
      soma += f.data.length;
    }
    if (soma > MAX_BYTES_TOTAL) return resposta(413, { erro: "As fotos ficaram grandes demais. Tente com menos páginas." });
    return responderComIA(chave, [
      { text: promptTranscrever(dados.dicas, lista.some((f) => f.rotulo)) },
      ...lista.flatMap((f) => [
        ...(typeof f.rotulo === "string" && f.rotulo ? [{ text: f.rotulo.slice(0, 60) + ":" }] : []),
        { inline_data: { mime_type: f.mime, data: f.data } },
      ]),
    ], modo);
  }

  if (modo === "redacao") {
    const texto = String(dados.texto || "").slice(0, 6000).trim();
    const lista = Array.isArray(fotos) ? fotos.slice(0, 3) : [];
    if (!texto && !lista.length) return resposta(400, { erro: "Tire foto da redação ou cole o texto." });
    let soma = 0;
    for (const f of lista) {
      if (!f || typeof f.data !== "string" || !/^image\/(jpeg|png|webp)$/.test(f.mime || "")) return resposta(400, { erro: "Formato de foto inválido." });
      soma += f.data.length;
    }
    if (soma > MAX_BYTES_TOTAL) return resposta(413, { erro: "As fotos ficaram grandes demais." });
    return responderComIA(chave, [
      { text: promptRedacao({ tema: String(dados.tema || "").slice(0, 300), tipo: dados.tipo === "escola" ? "escola" : "enem", texto }) },
      ...lista.map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } })),
    ], modo);
  }

  if (modo === "prova") {
    const lista = Array.isArray(fotos) ? fotos.slice(0, MAX_FOTOS) : [];
    if (!lista.length) return resposta(400, { erro: "Tire foto da prova corrigida." });
    let soma = 0;
    for (const f of lista) {
      if (!f || typeof f.data !== "string" || !/^image\/(jpeg|png|webp)$/.test(f.mime || "")) return resposta(400, { erro: "Formato de foto inválido." });
      soma += f.data.length;
    }
    if (soma > MAX_BYTES_TOTAL) return resposta(413, { erro: "As fotos ficaram grandes demais. Tente com menos páginas." });
    return responderComIA(chave, [
      { text: promptProva({ materia: String(materia || "").slice(0, 60), serie: dados.serie }) },
      ...lista.map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } })),
    ], modo);
  }

  if (modo === "prova_mais") {
    const focos = (Array.isArray(dados.focos) ? dados.focos : []).map((x) => String(x || "").slice(0, 200)).filter(Boolean).slice(0, 6);
    const erros = (Array.isArray(dados.erros) ? dados.erros : []).map((x) => String(x || "").slice(0, 300)).filter(Boolean).slice(0, 10);
    if (!focos.length) return resposta(400, { erro: "Faltam os assuntos para treinar." });
    return responderComIA(chave, [{ text: promptProvaMais({ materia: String(materia || "").slice(0, 60), focos, erros, serie: dados.serie }) }], modo);
  }

  if (modo === "duvida") {
    const pergunta = String(dados.pergunta || "").slice(0, 1500).trim();
    const lista = Array.isArray(fotos) ? fotos.slice(0, 2) : [];
    if (!pergunta && !lista.length) return resposta(400, { erro: "Tire uma foto do exercício ou escreva sua dúvida." });
    let soma = 0;
    for (const f of lista) {
      if (!f || typeof f.data !== "string" || !/^image\/(jpeg|png|webp)$/.test(f.mime || "")) return resposta(400, { erro: "Formato de foto inválido." });
      soma += f.data.length;
    }
    if (soma > MAX_BYTES_TOTAL) return resposta(413, { erro: "A foto ficou grande demais." });
    return responderComIA(chave, [
      { text: promptDuvida({ pergunta, simples: Boolean(dados.simples), serie: dados.serie }) },
      ...lista.map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } })),
    ], modo);
  }

  if (!Array.isArray(fotos) || fotos.length === 0) return resposta(400, { erro: "Envie pelo menos uma foto." });
  if (fotos.length > MAX_FOTOS) return resposta(400, { erro: `Envie no máximo ${MAX_FOTOS} fotos.` });

  let total = 0;
  for (const f of fotos) {
    if (!f || typeof f.data !== "string" || !/^image\/(jpeg|png|webp)$/.test(f.mime || "")) {
      return resposta(400, { erro: "Formato de foto inválido." });
    }
    total += f.data.length;
  }
  if (total > MAX_BYTES_TOTAL) return resposta(413, { erro: "As fotos ficaram grandes demais. Tente enviar menos fotos." });

  const dataHoje = /^\d{4}-\d{2}-\d{2}$/.test(hoje || "") ? hoje : new Date().toISOString().slice(0, 10);
  const texto = modo === "agenda"
    ? promptAgenda(dataHoje)
    : modo === "horario"
    ? promptHorario()
    : promptEstudo({ materia: String(materia || "").slice(0, 60), assunto: String(assunto || "").slice(0, 200), serie: dados.serie });

  const partes = [
    { text: texto },
    ...fotos.map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } })),
  ];

  return responderComIA(chave, partes, modo);
};

async function perguntarIA(chave, partes, modo) {
  const modelos = [process.env.GEMINI_MODEL, ...MODELOS_RESERVA].filter((m, i, a) => m && a.indexOf(m) === i);
  let ultimoErro = "Não foi possível falar com a IA.";
  for (const modelo of modelos) {
    let r;
    const rapido = PENSAR_POUCO.has(modo);
    const leitura = modo === "transcrever" ? "ajustes" : null;
    try {
      r = await chamarGemini(chave, modelo, [...partes, { text: REGRA_TEXTO }], rapido, leitura);
      // se este modelo não aceitar algum ajuste, tenta de novo do jeito mais simples
      if ((rapido || leitura) && r.status === 400 && /think|resolution|media/i.test(r.corpo?.error?.message || "")) r = await chamarGemini(chave, modelo, [...partes, { text: REGRA_TEXTO }], false, leitura ? "simples" : null);
      if (leitura && r.status === 400 && /resolution|media/i.test(r.corpo?.error?.message || "")) r = await chamarGemini(chave, modelo, [...partes, { text: REGRA_TEXTO }], false, null);
    }
    catch { ultimoErro = "Falha de conexão com a IA."; continue; }

    if (r.status === 404 || r.status === 400 && /not found|not supported/i.test(r.corpo?.error?.message || "")) {
      continue; // modelo não existe/foi desligado: tenta o próximo
    }
    if (r.status === 429) return { status: 429, erro: "Muita gente usando agora. Espere 1 minuto e tente de novo." };
    if (r.status !== 200) {
      ultimoErro = r.corpo?.error?.message || `Erro ${r.status} da IA.`;
      continue;
    }
    const cand = r.corpo?.candidates?.[0];
    const txt = (cand?.content?.parts || []).map((p) => p.text || "").join("");
    const json = extrairJSON(txt);
    if (!json) { ultimoErro = "A IA respondeu num formato inesperado. Tente de novo."; continue; }
    return { status: 200, json: { ...limparTudo(json), _modelo: modelo } };
  }
  return { status: 502, erro: ultimoErro };
}

async function responderComIA(chave, partes, modo) {
  const r = await perguntarIA(chave, partes, modo);
  if (r.json) return resposta(200, r.json);
  return resposta(r.status, { erro: r.erro });
}

/* ---------- ENEM: questões oficiais e parecidas ---------- */
const NOMES_AREA = { matematica: "Matemática", linguagens: "Linguagens e Códigos", natureza: "Ciências da Natureza", humanas: "Ciências Humanas" };

function textoQuestao(q, i) {
  const ctx = q.contexto.replace(/!\[[^\]]*\]\([^)]*\)/g, "[imagem]").slice(0, 1800);
  return `### ${i + 1}) ${q.fonte}
${ctx}
${q.pergunta}
${q.opcoes.map((o, k) => `${"ABCDE"[k]}) ${o.slice(0, 300)}`).join("\n")}
Gabarito oficial: ${"ABCDE"[q.correta]}`;
}

async function modoEnem(chave, d) {
  const area = String(d.area || "");
  if (!NOMES_AREA[area]) return resposta(400, { erro: "Escolha a área do ENEM." });
  const quantidade = Math.min(15, Math.max(3, parseInt(d.quantidade, 10) || 10));
  const { questoes, aviso } = await sortearQuestoes({
    area, ano: d.ano, idioma: d.idioma, assunto: String(d.assunto || "").slice(0, 80), quantidade,
  });
  if (!questoes.length) return resposta(502, { erro: aviso || "Não consegui buscar questões do ENEM agora. Tente de novo." });

  const titulo = `ENEM ${NOMES_AREA[area]}${d.ano ? " " + d.ano : ""}`;

  // Explicações da IA (se der tempo e houver chave); senão, fica o gabarito oficial.
  if (chave) {
    const prompt = `Você é professor de cursinho pré-ENEM. Para cada questão oficial abaixo, explique em 2 a 4 frases, em linguagem simples, por que o gabarito oficial está certo (e, se couber, por que a pegadinha principal está errada). Se a questão depende de uma imagem que você não vê, explique pelo que dá para entender do texto.

${questoes.map(textoQuestao).join("\n\n")}

Responda SOMENTE com JSON: {"explicacoes":["explicação da questão 1", "..."]} na mesma ordem.`;
    const r = await Promise.race([perguntarIA(chave, [{ text: prompt }]), new Promise((ok) => setTimeout(() => ok({}), 35000))]);
    const exps = r.json && Array.isArray(r.json.explicacoes) ? r.json.explicacoes : [];
    questoes.forEach((q, i) => { if (exps[i]) q.explicacao = String(exps[i]); });
  }
  questoes.forEach((q) => {
    q.explicacao = `Gabarito oficial: letra ${"ABCDE"[q.correta]}.${q.explicacao ? " " + q.explicacao : ""}`;
    q.fixo = true; // mantém a ordem A–E da prova
  });

  return resposta(200, limparTudo({
    titulo, materia: NOMES_AREA[area], aviso,
    resumo: [
      "Leia primeiro o comando (a pergunta) e depois o texto-base: assim você já sabe o que procurar.",
      "No ENEM, a resposta quase sempre está no texto, no gráfico ou na imagem. Volte nele antes de marcar.",
      "Elimine as alternativas que extrapolam o texto ou usam palavras absolutas como \"sempre\" e \"nunca\".",
      "Comece pelas questões mais fáceis e deixe as longas para o fim. São cerca de 3 minutos por questão.",
    ],
    flashcards: [],
    quiz: questoes,
  }));
}

async function bancoEnemParecido(chave, d) {
  const area = String(d.area || "");
  const quantidade = Math.min(15, Math.max(3, parseInt(d.quantidade, 10) || 10));
  let base = [];
  try {
    const r = await sortearQuestoes({ area, ano: d.ano, idioma: d.idioma, assunto: String(d.assunto || "").slice(0, 80), quantidade });
    base = r.questoes;
  } catch {}
  if (!base.length) return null; // sem base: cai no modo antigo (sem referência)

  const prompt = `Você é um professor brasileiro que prepara alunos para o ENEM.
Abaixo estão questões OFICIAIS do ENEM. Para CADA uma, crie UMA questão nova e inédita que cobre a mesma habilidade, no mesmo estilo e dificuldade, mas com outro contexto, outros números e outro texto-base (escreva um texto-base curto e original). Não copie trechos da original.

${base.map(textoQuestao).join("\n\n")}

Regras:
- 5 alternativas, só uma correta, "correta" é o índice (0 a 4). Varie a posição da certa.
- Confira as contas e os fatos.
- "inspirada": copie exatamente a referência da original (ex.: "ENEM 2019 · Questão 137").
- "explicacao": raciocínio em 2 a 4 frases.

Responda SOMENTE com JSON:
{"titulo":"título curto","materia":"${NOMES_AREA[area]}","resumo":["4 a 6 dicas práticas para essa área do ENEM"],"flashcards":[],"quiz":[{"inspirada":"ENEM 2019 · Questão 137","pergunta":"texto-base + comando","opcoes":["","","","",""],"correta":0,"explicacao":""}]}`;
  const r = await perguntarIA(chave, [{ text: prompt }]);
  if (!r.json) return { erro: r.erro, status: r.status };
  const refs = new Set(base.map((q) => q.fonte));
  (r.json.quiz || []).forEach((q, i) => {
    const ref = refs.has(q?.inspirada) ? q.inspirada : base[i]?.fonte;
    if (q && ref) q.fonte = `Parecida com: ${ref}`;
  });
  return r.json;
}

module.exports.config = { maxDuration: 60 };
