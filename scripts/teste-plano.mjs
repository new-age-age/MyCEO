// ============================================================
// Teste automatizado do plano de desenvolvimento (gestor/plano.js).
// Roda com banco temporário (GESTOR_DATA_DIR) e sem monitor, NUNCA toca
// nos dados reais. Usa dependências falsas (stubs) — nada é executado de verdade.
// Uso: node scripts/teste-plano.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";

process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-plano-"));
process.env.GESTOR_SEM_MONITOR = "1";

const { listarPlano, obterEtapa, adicionarEtapa, atualizarEtapa, proximaEtapa, tickPlano, resumoPlano } = await import("../gestor/plano.js");

const casos = [];
const caso = (nome, fn) => casos.push({ nome, fn });

// ---------- stubs de dependências ----------
let autodevFake = null;   // { id, estado, detalhe }
let tarefaFake = null;    // { id, estado, veredito }
let iniciarChamadas = 0;
let criarChamadas = 0;
const runPSResultados = {}; // verificacao -> { ok, codigo, saida }

const stubs = {
  async iniciarAlteracao({ objetivo }) {
    iniciarChamadas++;
    if (iniciarChamadas === 999) throw new Error("já há uma alteração do app em andamento (x); uma por vez"); // nunca usado: reserva
    autodevFake = { id: "ad_fake_" + iniciarChamadas, estado: "desenvolvendo", detalhe: "", objetivo };
    return { id: autodevFake.id, tarefa: "t_fake", branch: "auto/" + autodevFake.id };
  },
  getAutodev(id) { return autodevFake && autodevFake.id === id ? { ...autodevFake } : null; },
  createTask({ objetivo }) { criarChamadas++; tarefaFake = { id: "t_fake_" + criarChamadas, estado: "executando", veredito: "", resultado: "" }; return { ...tarefaFake }; },
  getTask(id) { return tarefaFake && tarefaFake.id === id ? { ...tarefaFake } : null; },
  async runPS(comando) { return runPSResultados[comando] || { ok: false, codigo: 1, saida: "", erro: "sem stub" }; },
  lerPublicacao() { return autodevFake?.publicacao || null; },
  async notify() { return { ok: true }; },
};

const limpar = () => { // zera a fila entre casos
  const { db } = null || {};
};
const { db } = await import("../gestor/db.js");
db.prepare("DELETE FROM plano").run();
db.prepare("DELETE FROM audit WHERE origem='plano'").run();

// (a) dependências e prioridade
caso("proximaEtapa respeita dependências e prioridade", () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "A", tipo: "tarefa", prioridade: 10, objetivo: "etapa A" });
  adicionarEtapa({ codigo: "B", tipo: "tarefa", prioridade: 5, objetivo: "etapa B", depende: ["A"] }); // prioridade menor, mas depende de A
  adicionarEtapa({ codigo: "U", tipo: "usuario", prioridade: 1, objetivo: "só o usuário" }); // nunca escolhida
  if (proximaEtapa()?.codigo !== "A") throw new Error("esperava A (B depende de A; U é de usuário)");
  atualizarEtapa("A", { estado: "concluida" });
  if (proximaEtapa()?.codigo !== "B") throw new Error("após A concluída, esperava B");
  return "A antes de B; U nunca escolhida";
});

// (b) tick inicia uma autodev e grava executando+ref; segunda não inicia
caso("tick inicia autodev; segunda espera", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "P1", tipo: "autodev", prioridade: 10, objetivo: "alteração 1" });
  adicionarEtapa({ codigo: "P2", tipo: "autodev", prioridade: 20, objetivo: "alteração 2" });
  await tickPlano(stubs);
  const e1 = obterEtapa("P1"), e2 = obterEtapa("P2");
  if (e1.estado !== "executando" || !e1.ref) throw new Error(`P1 deveria estar executando com ref; está ${e1.estado}`);
  if (e2.estado !== "pendente") throw new Error(`P2 deveria continuar pendente; está ${e2.estado}`);
  if (iniciarChamadas !== 1) throw new Error(`iniciarAlteracao chamado ${iniciarChamadas}x`);
  return `P1 executando (ref ${e1.ref}), P2 pendente`;
});

// (c) autodev publicada+validada => concluída; dependente é iniciada no mesmo tick
caso("autodev publicada e validada conclui; dependente inicia no mesmo tick", async () => {
  atualizarEtapa("P2", { estado: "pendente" });
  adicionarEtapa({ codigo: "P3", tipo: "tarefa", objetivo: "etapa seguinte", depende: ["P1"], executor: "powershell" });
  autodevFake = { ...autodevFake, estado: "publicada", publicacao: { id: autodevFake.id, validada: true } };
  await tickPlano(stubs);
  if (obterEtapa("P1").estado !== "concluida") throw new Error(`P1 deveria estar concluída; está ${obterEtapa("P1").estado}`);
  const e3 = obterEtapa("P3");
  if (e3.estado !== "executando" || !e3.ref) throw new Error(`P3 (dependente) deveria iniciar no mesmo tick; está ${e3.estado}`);
  return `P1 concluída; P3 executando (ref ${e3.ref})`;
});

// (d) falha => tentativa+1 e volta a pendente; após max_tentativas, bloqueada
caso("falha volta a pendente; no máximo bloqueada", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "F1", tipo: "tarefa", objetivo: "falha 1", max_tentativas: 2 });
  await tickPlano(stubs); // inicia tarefa t_fake_1
  tarefaFake = { ...tarefaFake, estado: "falhou", veredito: "deu ruim" };
  await tickPlano(stubs); // registra falha 1 → pendente
  const d1 = obterEtapa("F1");
  if (d1.estado !== "pendente" || d1.tentativas !== 1) throw new Error(`esperava pendente com 1 tentativa; está ${d1.estado} (${d1.tentativas})`);
  await tickPlano(stubs); // inicia de novo (t_fake_2)
  tarefaFake = { ...tarefaFake, estado: "falhou", veredito: "deu ruim de novo" };
  await tickPlano(stubs); // falha 2 == max_tentativas → bloqueada
  const d2 = obterEtapa("F1");
  if (d2.estado !== "bloqueada") throw new Error(`esperava bloqueada; está ${d2.estado}`);
  if (!d2.motivo) throw new Error("bloqueada sem motivo");
  return `pendente (1 tentativa) → bloqueada com motivo`;
});

// (e) etapa usuario com verificação
caso("usuario: verificação ok conclui; falha fica aguardando", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "U1", tipo: "usuario", objetivo: "usuário faz algo", verificacao: "CHK-OK" });
  adicionarEtapa({ codigo: "U2", tipo: "usuario", objetivo: "usuário faz outro", verificacao: "CHK-RUIM" });
  runPSResultados["CHK-OK"] = { ok: true, codigo: 0, saida: "confirmação vista" };
  runPSResultados["CHK-RUIM"] = { ok: false, codigo: 1, saida: "ainda não" };
  await tickPlano(stubs);
  const u1 = obterEtapa("U1"), u2 = obterEtapa("U2");
  if (u1.estado !== "concluida" || !/confirmação vista/.test(u1.evidencia)) throw new Error(`U1 esperava concluida com evidência; está ${u1.estado} (${u1.evidencia})`);
  if (u2.estado !== "aguardando_usuario") throw new Error(`U2 esperava aguardando_usuario; está ${u2.estado}`);
  // sem verificação: fica aguardando
  adicionarEtapa({ codigo: "U3", tipo: "usuario", objetivo: "sem verificação" });
  await tickPlano(stubs);
  if (obterEtapa("U3").estado !== "aguardando_usuario") throw new Error("U3 deveria ficar aguardando_usuario");
  return "ok→concluida com evidência; erro→aguardando; sem verificação→aguardando";
});

// (f) fila nunca parada
caso("fila nunca parada: etapa executável é iniciada no tick", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "R1", tipo: "tarefa", objetivo: "executável isolado", executor: "powershell" });
  await tickPlano(stubs);
  const r = obterEtapa("R1");
  if (r.estado !== "executando" || !r.ref) throw new Error(`esperava executando com ref; está ${r.estado}`);
  return `R1 executando (ref ${r.ref})`;
});

// (g) resumo
caso("resumoPlano calcula percentual", () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "C1", tipo: "tarefa", objetivo: "x" });
  adicionarEtapa({ codigo: "C2", tipo: "tarefa", objetivo: "y" });
  adicionarEtapa({ codigo: "C3", tipo: "tarefa", objetivo: "z" });
  atualizarEtapa("C1", { estado: "concluida" });
  atualizarEtapa("C2", { estado: "cancelada" });
  atualizarEtapa("C3", { estado: "pendente" });
  const r = resumoPlano();
  if (r.total !== 3) throw new Error("total errado: " + r.total);
  if (Math.abs(r.percentual_concluido - 0.5) > 1e-9) throw new Error("percentual esperava 0.5, veio " + r.percentual_concluido);
  return `total 3, 50% concluído (cancelada fora da conta)`;
});

// (h) erro "já há uma alteração" não conta tentativa
caso("iniciarAlteracao ocupado: espera sem contar tentativa", async () => {
  db.prepare("DELETE FROM plano").run();
  const ocupado = {
    ...stubs,
    async iniciarAlteracao() { throw new Error("já há uma alteração do app em andamento (ad_x); uma por vez"); },
  };
  adicionarEtapa({ codigo: "O1", tipo: "autodev", objetivo: "teste de espera" });
  await tickPlano(ocupado);
  const o = obterEtapa("O1");
  if (o.estado !== "pendente" || o.tentativas !== 0) throw new Error(`esperava pendente com 0 tentativas; está ${o.estado} (${o.tentativas})`);
  return "segue pendente, sem tentativa";
});

// (i) emergência: o tick não faz nada
caso("emergência ativa: o tick não age", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "E1", tipo: "tarefa", objetivo: "não deve iniciar" });
  const antes = iniciarChamadas + criarChamadas;
  const r = await tickPlano({ ...stubs, emergencyActive: () => true });
  if (r.emergencia !== true) throw new Error("esperava aviso de emergência");
  if (iniciarChamadas + criarChamadas !== antes) throw new Error("nada devia ter sido iniciado durante a emergência");
  if (obterEtapa("E1").estado !== "pendente") throw new Error("etapa não pode mudar de estado na emergência");
  return "nenhuma etapa iniciada nem alterada";
});

// (j) o supervisor NUNCA roda com GESTOR_SEM_MONITOR=1 (usado pela verificação de integridade)
caso("supervisor não roda com GESTOR_SEM_MONITOR=1", async () => {
  const { iniciarSupervisorPlano } = await import("../gestor/plano.js");
  const antes = process.env.GESTOR_SEM_MONITOR;
  process.env.GESTOR_SEM_MONITOR = "1";
  const t = iniciarSupervisorPlano();
  process.env.GESTOR_SEM_MONITOR = antes || "";
  if (t !== null) throw new Error("esperava null com GESTOR_SEM_MONITOR=1");
  return "iniciarSupervisorPlano() devolve null (nenhum timer criado)";
});

// (k) passagem automática à etapa seguinte: 3 etapas em cadeia, cada uma em seu tick
caso("passagem automática à etapa seguinte (cadeia)", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "S1", tipo: "tarefa", objetivo: "primeira", executor: "powershell" });
  adicionarEtapa({ codigo: "S2", tipo: "tarefa", objetivo: "segunda", executor: "powershell", depende: ["S1"] });
  adicionarEtapa({ codigo: "S3", tipo: "tarefa", objetivo: "terceira", executor: "powershell", depende: ["S2"] });
  const Ordem = ["S1", "S2", "S3"];
  for (let i = 0; i < 3; i++) {
    await tickPlano(stubs);
    const emExec = db.prepare("SELECT codigo FROM plano WHERE estado='executando'").all().map(r => r.codigo);
    const esperado = Ordem[i];
    if (emExec[0] !== esperado) throw new Error(`esperava ${esperado} executando; veio ${JSON.stringify(emExec)}`);
    // conclui a tarefa do executor
    if (tarefaFake) tarefaFake = { ...tarefaFake, estado: "concluida", resultado: "feito" };
  }
  await tickPlano(stubs); // o último tick conclui S3 e não deixa nada parado
  const s3 = obterEtapa("S3");
  if (s3.estado !== "concluida") throw new Error(`S3 esperava concluida; está ${s3.estado}`);
  if (db.prepare("SELECT codigo FROM plano WHERE estado='executando'").all().length) throw new Error("sobrou etapa em execução sem tarefa");
  return "S1 → S2 → S3 em cadeia, todas concluídas";
});

// (l) ticks sobrepostos não rodam duas vezes ao mesmo tempo
caso("ticks sobrepostos são ignorados", async () => {
  db.prepare("DELETE FROM plano").run();
  adicionarEtapa({ codigo: "OV1", tipo: "tarefa", objetivo: "sobreposto", executor: "powershell" });
  let liberou = false;
  const lento = {
    ...stubs,
    // segura o primeiro tick dentro do runPS da verificação de etapa 'usuario'
    async runPS(comando) { return stubs.runPS(comando); },
  };
  // segura o tick de verdade com uma verificação de usuário lenta
  adicionarEtapa({ codigo: "OV2", tipo: "usuario", objetivo: "lento", verificacao: "LENTO" });
  lento.runPS = async () => { while (!liberou) await new Promise(r => setTimeout(r, 20)); return { ok: true, codigo: 0, saida: "ok" }; };
  const p1 = tickPlano(lento);
  await new Promise(r => setTimeout(r, 60));
  const p2 = await tickPlano(stubs); // segundo tick enquanto o primeiro está em andamento
  if (!p2.ocupado) throw new Error("esperava {ocupado:true} no tick sobreposto");
  liberou = true;
  await p1;
  return "segundo tick retornou ocupado:true";
});

let falhas = 0;
for (const c of casos) {
  try { const r = await c.fn(); console.log("PASSOU " + c.nome + (r ? " — " + r : "")); }
  catch (e) { falhas++; console.log("FALHOU " + c.nome + " — " + e.message); }
}

try { db.close(); } catch {}
try { fs.rmSync(process.env.GESTOR_DATA_DIR, { recursive: true, force: true }); } catch {}
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
