// ============================================================
// Teste unitário: automação obrigatória quando o usuário pede agendamento
// Usa GESTOR_LLM_FAKE para roteiro determinístico sem chamar LLM real
// Roda com banco temporário (GESTOR_DATA_DIR), sem monitor, NÃO toca dados reais
// Uso: node scripts/teste-agendamento-automacao.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-agendamento-"));
process.env.GESTOR_DATA_DIR = tmp;
process.env.GESTOR_SEM_MONITOR = "1";
process.env.GESTOR_LLM_FAKE = path.join(tmp, "llm-roteiro.json");

const { gestorTurn } = await import("../gestor/brain.js");
const { db } = await import("../gestor/db.js");

// ============================================================
// TESTE 1: "daqui a 2 minutos" → modelo chama tarefa_criar (errado), correção força automacao_criar
// ============================================================
console.log("=== TESTE 1: 'daqui a 2 minutos' - modelo tenta tarefa_criar, correção força automacao_criar ===");
const roteiro1 = [
  { // 1ª resposta: modelo chama tarefa_criar (errado para agendamento)
    tool_calls: [{
      name: "tarefa_criar",
      args: { executor: "powershell", titulo: "Automação 2 min", objetivo: "wait 120; Set-Content arquivo.txt 'teste'" }
    }]
  },
  { // 2ª resposta (após correção): modelo chama automacao_criar corretamente
    tool_calls: [{
      name: "automacao_criar",
      args: {
        nome: "Teste 2 min",
        objetivo: "Gravar texto no arquivo",
        agenda: { tipo: "unica", quando: new Date(Date.now() + 120000).toISOString() },
        acao: { tipo: "powershell", comando: "Set-Content -LiteralPath 'arquivo.txt' -Value 'teste' -Encoding UTF8" }
      }
    }]
  },
  { text: "Automação criada: au_xxx executará em 2 minutos" }
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro1));

const r1 = await gestorTurn({
  userText: "Crie uma automação que rode uma vez daqui a 2 minutos e grave o texto 'teste' no arquivo arquivo.txt usando PowerShell",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["tarefa_criar", "automacao_criar", "powershell"],
});

const temAutomacaoCriar = r1.ferramentas.some(f => f.nome === "automacao_criar" && f.ok);
const temTarefaCriar = r1.ferramentas.some(f => f.nome === "tarefa_criar");
if (!temAutomacaoCriar) {
  console.log("FALHOU: esperava automacao_criar executada com sucesso, ferramentas:", r1.ferramentas.map(f => f.nome + (f.ok ? " OK" : " FALHOU")).join(", "));
  process.exit(1);
}
if (temTarefaCriar) {
  console.log("FALHOU: tarefa_criar não deveria ter sido executada (interceptada)");
  process.exit(1);
}
if (!/automa[çc][aã]o.*criada|agendada/i.test(r1.texto)) {
  console.log("FALHOU: resposta final deveria confirmar automação criada, veio:", r1.texto);
  process.exit(1);
}
console.log("PASSOU: automacao_criar executada, tarefa_criar interceptada, resposta =", r1.texto.slice(0, 120));

// ============================================================
// TESTE 2: "todo dia às 9h" → modelo chama tarefa_criar, correção força automacao_criar
// ============================================================
console.log("\n=== TESTE 2: 'todo dia às 9h' - modelo tenta tarefa_criar, correção força automacao_criar ===");
const roteiro2 = [
  { tool_calls: [{ name: "tarefa_criar", args: { executor: "claude", titulo: "Diário 9h", objetivo: "fazer algo todo dia às 9h" } }] },
  { tool_calls: [{ name: "automacao_criar", args: { nome: "Diário 9h", objetivo: "Executar diariamente", agenda: { tipo: "diario", hora: "09:00" }, acao: { tipo: "gestor", prompt: "executar rotina diária" } } }] },
  { text: "Automação diária criada: au_yyy roda todo dia às 09:00" }
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro2));

const r2 = await gestorTurn({
  userText: "Crie uma automação que rode todo dia às 9h da manhã",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["tarefa_criar", "automacao_criar"],
});

const temAutomacao2 = r2.ferramentas.some(f => f.nome === "automacao_criar" && f.ok);
const temTarefa2 = r2.ferramentas.some(f => f.nome === "tarefa_criar");
if (!temAutomacao2 || temTarefa2) {
  console.log("FALHOU: automacao_criar OK?", temAutomacao2, "tarefa_criar executada?", temTarefa2, "ferramentas:", r2.ferramentas.map(f => f.nome + (f.ok ? " OK" : " FALHOU")).join(", "));
  process.exit(1);
}
console.log("PASSOU: automação diária criada corretamente");

// ============================================================
// TESTE 3: "toda semana" → modelo NÃO chama automacao_criar nem após correção → resposta honesta
// ============================================================
console.log("\n=== TESTE 3: 'toda semana' - modelo não executa automacao_criar nem após correção (resposta honesta) ===");
const roteiro3 = [
  { tool_calls: [{ name: "tarefa_criar", args: { executor: "powershell", titulo: "Semanal", objetivo: "rodar toda semana" } }] },
  { text: "Já criei a automação semanal" }, // 2ª: finge que fez (sem tool call)
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro3));

const r3 = await gestorTurn({
  userText: "Crie uma automação que rode toda semana na segunda-feira",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["tarefa_criar", "automacao_criar", "powershell"],
});

const temAutomacao3 = r3.ferramentas.some(f => f.nome === "automacao_criar" && f.ok);
const temTarefa3 = r3.ferramentas.some(f => f.nome === "tarefa_criar" && f.ok);
if (temAutomacao3) {
  console.log("FALHOU: não deveria ter automacao_criar (modelo não chamou)");
  process.exit(1);
}
if (!/Não criei a automação|não foi executada com sucesso/i.test(r3.texto)) {
  console.log("FALHOU: esperava resposta honesta de não criação, veio:", r3.texto);
  process.exit(1);
}
console.log("PASSOU: resposta honesta =", r3.texto.slice(0, 120));

// ============================================================
// TESTE 4: Verdade - "Automação agendada: t_xxx" SEM automacao_criar → bloqueado
// ============================================================
console.log("\n=== TESTE 4: Verdade bloqueia 'Automação agendada: t_xxx' sem automacao_criar ===");
const roteiro4 = [
  { tool_calls: [{ name: "tarefa_criar", args: { executor: "powershell", titulo: "Fake auto", objetivo: "wait 120" } }] },
  { text: "Automação agendada: t_abc123 (executará em 2 min)" },
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro4));

const r4 = await gestorTurn({
  userText: "Agende uma automação para daqui a 2 min",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["tarefa_criar", "automacao_criar", "powershell"],
});

// A frase "Automação agendada: t_abc123" deve ser bloqueada pelo portão da verdade
// porque não há automacao_criar executada
if (r4.texto.includes("Automação agendada: t_abc123")) {
  console.log("FALHOU: frase 'Automação agendada: t_abc123' NÃO deveria chegar à CEO (bloqueada pelo portão da verdade)");
  process.exit(1);
}
// Deve ter bloqueio registrado
const temBloqueioAutomacao = r4.bloqueadas.some(b => b.tipo === "automação");
if (!temBloqueioAutomacao) {
  console.log("FALHOU: esperava bloqueio do tipo 'automação', bloqueadas:", r4.bloqueadas);
  process.exit(1);
}
console.log("PASSOU: frase de automação falsa bloqueada, resposta =", r4.texto.slice(0, 120));

// ============================================================
// TESTE 5: Pergunta sobre automação NÃO dispara exigência (não é pedido)
// ============================================================
console.log("\n=== TESTE 5: Pergunta 'o que é automação?' NÃO exige automacao_criar ===");
const roteiro5 = [
  { text: "Automação é uma rotina que roda sozinha no horário agendado." }
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro5));

const r5 = await gestorTurn({
  userText: "O que é uma automação?",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["automacao_criar"],
});

if (r5.ferramentas.some(f => f.nome === "automacao_criar")) {
  console.log("FALHOU: pergunta não deveria forçar automacao_criar, ferramentas:", r5.ferramentas.map(f => f.nome).join(", "));
  process.exit(1);
}
console.log("PASSOU: pergunta não forçou tool call, resposta =", r5.texto.slice(0, 120));

// ============================================================
// TESTE 6: Negação "não crie automação" NÃO exige automacao_criar
// ============================================================
console.log("\n=== TESTE 6: Negação 'não crie automação' NÃO exige automacao_criar ===");
const roteiro6 = [
  { text: "Entendido, não vou criar." }
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro6));

const r6 = await gestorTurn({
  userText: "Não crie automação, só me explique",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["automacao_criar"],
});

if (r6.ferramentas.some(f => f.nome === "automacao_criar")) {
  console.log("FALHOU: negação não deveria forçar automacao_criar, ferramentas:", r6.ferramentas.map(f => f.nome).join(", "));
  process.exit(1);
}
console.log("PASSOU: negação não forçou tool call, resposta =", r6.texto.slice(0, 120));

// ============================================================
// Limpeza
// ============================================================
try {
  for (const t of db.prepare("SELECT id FROM tasks").all()) {
    try { db.prepare("DELETE FROM tasks WHERE id=?").run(t.id); } catch {}
  }
  for (const a of db.prepare("SELECT id FROM automations").all()) {
    try { db.prepare("DELETE FROM automations WHERE id=?").run(a.id); } catch {}
  }
  db.close();
} catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

console.log("\n=== TODOS OS CASOS PASSARAM ===");