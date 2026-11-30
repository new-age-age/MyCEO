// Supervisor de progresso real: banco isolado, repositório Git real e nenhum executor de IA.
// Uso: node scripts/teste-supervisor-progresso.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-supervisor-"));
process.env.GESTOR_DATA_DIR = path.join(tmp, "dados");
process.env.GESTOR_SEM_MONITOR = "1";
process.env.GESTOR_DIAG_MIN = "10";
process.env.GESTOR_TROCA_MIN = "15";
process.env.GESTOR_PROGRESSO_INTERVALO_MIN = "5";
process.env.GESTOR_SEM_PROGRESSO_MIN = "20";

let db;
let falhas = 0;
try {
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, windowsHide: true, timeout: 20000, stdio: "ignore" });
  git("init");
  fs.writeFileSync(path.join(repo, "arquivo.txt"), "base\n");
  git("add", "arquivo.txt");
  git("-c", "user.name=Teste Supervisor", "-c", "user.email=supervisor@example.invalid", "commit", "-m", "base de teste");

  const { impressaoDigital, avaliarProgresso } = await import("../gestor/progresso.js");
  const { verificarProgressoReal, verificarSemProgresso, codexSemCota, getTask, taskEvents, checkpoint, listCheckpoints, buildPrompt } = await import("../gestor/tasks.js");
  ({ db } = await import("../gestor/db.js"));
  const { setEmergency } = await import("../gestor/permissions.js");
  const min = 60000;
  const base = Date.now();
  let seq = 0;
  const casos = [];
  const caso = (nome, fn) => casos.push({ nome, fn });
  const linha = id => db.prepare("SELECT * FROM task_progresso WHERE task=?").get(id);
  const eventos = (id, tipo) => taskEvents(id, 100).filter(e => e.tipo === tipo);
  const evento = (id, tipo, texto, quando = base + min) => db.prepare("INSERT INTO task_events(task,tipo,texto,criado) VALUES(?,?,?,?)").run(id, tipo, texto, quando);
  const nova = async ({ executor = "claude_gratis", objetivo = "implementar um passo verificável", estado = "executando" } = {}) => {
    const id = "sup_teste_" + ++seq;
    db.prepare(`INSERT INTO tasks(id,executor,titulo,objetivo,diretorio,estado,criado,atualizado,iniciado,ultima_atividade,sessao_executor)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, executor, id, objetivo, repo, estado, base, base, base, base, "sessao-anterior");
    const digital = await impressaoDigital(repo);
    assert.match(digital, /^[a-f0-9]{40}$/);
    db.prepare("INSERT OR REPLACE INTO task_progresso(task,digital,checkpoints,ultimo_real,diagnosticado,verificado) VALUES(?,?,0,?,0,?)").run(id, digital, base, base);
    return getTask(id);
  };
  const avaliar = (t, minutos, extras = {}) => avaliarProgresso(t, base + minutos * min, {
    estado: linha(t.id), digital: linha(t.id).digital, checkpoints: 0, processoVivo: false, eventos: [], ...extras,
  });
  const verificar = async (t, minutos) => {
    const resultados = await verificarProgressoReal(base + minutos * min);
    const resultado = resultados.find(r => r.id === t.id);
    assert.ok(resultado, "supervisor deve verificar a tarefa " + t.id);
    return resultado;
  };

  caso("(a) alteração em arquivo rastreado muda hash e registra progresso real", async () => {
    const t = await nova();
    const antes = linha(t.id).digital;
    fs.appendFileSync(path.join(repo, "arquivo.txt"), "alteração verificável\n");
    const depois = await impressaoDigital(repo);
    assert.notEqual(depois, antes);
    assert.equal((await verificar(t, 15)).acao, "ok");
    assert.equal(linha(t.id).ultimo_real, base + 15 * min);
    assert.equal(linha(t.id).digital, depois);
    assert.equal(getTask(t.id).estado, "executando");
    assert.equal(await impressaoDigital(path.join(tmp, "dados")), "", "diretório sem Git não produz hash");
  });

  caso("(b) leitura repetida por 10 minutos diagnostica uma única vez", async () => {
    const t = await nova({ estado: "recebida" });
    for (let i = 1; i <= 3; i++) evento(t.id, "progresso", "Read gestor/tasks.js", base + i * min);
    // Atividade recente não deve renovar o relógio de progresso real.
    db.prepare("UPDATE tasks SET ultima_atividade=? WHERE id=?").run(base + 10 * min, t.id);
    assert.equal((await verificar(t, 10)).acao, "diagnosticar");
    assert.equal(eventos(t.id, "diagnostico").length, 1);
    assert.match(eventos(t.id, "diagnostico")[0].texto, /leitura|arquivos/i);
    assert.equal(linha(t.id).ultimo_real, base);
    assert.notEqual(avaliar(t, 11).acao, "diagnosticar");
    assert.deepEqual(await verificarProgressoReal(base + 11 * min), [], "intervalo por tarefa impede nova consulta");
    assert.equal(eventos(t.id, "diagnostico").length, 1);
  });

  caso("(c) 15 minutos troca claude_gratis por codex e preserva checkpoint", async () => {
    const t = await nova();
    checkpoint(t.id, "primeiro passo concluído");
    db.prepare("UPDATE task_progresso SET checkpoints=1 WHERE task=?").run(t.id);
    assert.equal((await verificar(t, 15)).acao, "trocar");
    const atual = getTask(t.id);
    assert.equal(atual.estado, "fila");
    assert.equal(atual.executor, "codex");
    assert.equal(atual.sessao_executor, "");
    const checkpoints = listCheckpoints(t.id);
    assert.ok(checkpoints.some(c => c.etapa === "primeiro passo concluído"));
    assert.ok(checkpoints.some(c => c.estado === "sem_progresso" && /15/.test(c.etapa)));
    assert.match(buildPrompt(atual), /primeiro passo concluído/);
    assert.equal(eventos(t.id, "troca_executor").length, 1);
    assert.ok(db.prepare("SELECT id FROM audit WHERE acao='troca_executor' AND detalhe LIKE ?").get("%" + t.id + "%"));
  });

  caso("(d) operação legítima com processo vivo adia até 30 minutos", async () => {
    const t = await nova();
    for (const comando of ["npm ci", "npm install", "npm test", "node scripts/teste-checkpoints.mjs", "pip install pacote", "build", "baixando pacote", "download", "verificar-integridade"]) {
      for (const minutos of [10, 15, 29.99]) {
        const r = avaliar(t, minutos, { ultimoEvento: comando, processoVivo: true });
        assert.equal(r.acao, "legitimo", comando + " em " + minutos + " min");
        assert.equal(r.estado.ultimo_real, base, "operação longa não é progresso real");
      }
      assert.equal(avaliar(t, 30, { ultimoEvento: comando, processoVivo: true }).acao, "trocar", comando + " em 30 min");
      assert.equal(avaliar(t, 15, { ultimoEvento: comando, processoVivo: false }).acao, "trocar", comando + " sem processo vivo");
    }
    assert.equal(avaliar(t, 15, { ultimoEvento: "Read arquivo.js", processoVivo: true }).acao, "trocar");
    db.prepare("UPDATE tasks SET pid=?,progresso=? WHERE id=?").run(process.pid, "npm test", t.id);
    assert.equal((await verificar(t, 15)).acao, "legitimo");
    assert.equal(getTask(t.id).estado, "executando");
    assert.equal(linha(t.id).ultimo_real, base);
    // O PID deste teste é usado apenas para a observação legítima, nunca para interrupção.
    db.prepare("UPDATE tasks SET pid=0 WHERE id=?").run(t.id);
  });

  caso("(e) emergência ativa impede diagnóstico, interrupção e troca", async () => {
    const t = await nova();
    setEmergency(true, "teste");
    const antes = JSON.stringify({ task: getTask(t.id), progresso: linha(t.id), eventos: taskEvents(t.id), checkpoints: listCheckpoints(t.id) });
    const auditorias = db.prepare("SELECT COUNT(*) AS n FROM audit").get().n;
    try {
      assert.deepEqual(await verificarProgressoReal(base + 60 * min), []);
      assert.deepEqual(verificarSemProgresso(base + 60 * min), []);
      assert.equal(JSON.stringify({ task: getTask(t.id), progresso: linha(t.id), eventos: taskEvents(t.id), checkpoints: listCheckpoints(t.id) }), antes);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit").get().n, auditorias);
    } finally { setEmergency(false, "teste"); }
  });

  caso("checkpoint novo e CHECKPOINT na saída renovam progresso somente uma vez", async () => {
    const t = await nova();
    checkpoint(t.id, "etapa nova");
    assert.equal((await verificar(t, 15)).acao, "ok");
    assert.equal(linha(t.id).ultimo_real, base + 15 * min);
    evento(t.id, "progresso", "CHECKPOINT: etapa indicada na saída", base + 19 * min);
    assert.equal((await verificar(t, 20)).acao, "ok");
    assert.equal(linha(t.id).ultimo_real, base + 20 * min);
    await verificar(t, 25);
    assert.equal(linha(t.id).ultimo_real, base + 20 * min, "a mesma saída não renova progresso novamente");
    assert.equal((await verificar(t, 30)).acao, "diagnosticar");
  });

  caso("[sem_fallback] mantém claude_gratis após interrupção", async () => {
    const t = await nova({ objetivo: "implementar [sem_fallback]" });
    assert.equal((await verificar(t, 15)).acao, "trocar");
    assert.equal(getTask(t.id).estado, "fila");
    assert.equal(getTask(t.id).executor, "claude_gratis");
    assert.ok(listCheckpoints(t.id).some(c => c.estado === "sem_progresso"));
  });

  caso("limite 429 do Codex seleciona claude_gratis", async () => {
    const t = await nova({ executor: "codex" });
    evento(t.id, "erro", "Codex: rate limit exceeded HTTP 429");
    assert.equal((await verificar(t, 15)).acao, "trocar");
    assert.equal(getTask(t.id).executor, "claude_gratis");
    assert.equal(getTask(t.id).estado, "fila");
    assert.match(eventos(t.id, "troca_executor")[0].texto, /limite|429/i);
  });

  caso("Codex sem limite recebe nova estratégia uma única vez", async () => {
    const nota = "[NOVA ESTRATEGIA] implemente direto o menor passo verificavel, sem nova investigacao";
    for (const objetivo of ["implementar função", "implementar função\n\n" + nota]) {
      const t = await nova({ executor: "codex", objetivo });
      assert.equal((await verificar(t, 15)).acao, "trocar");
      assert.equal(getTask(t.id).executor, "codex");
      assert.equal(getTask(t.id).objetivo.split(nota).length - 1, 1);
      // Evita que o pump agendado inicie a tarefa durante a próxima consulta Git.
      db.prepare("UPDATE tasks SET estado='cancelada' WHERE id=?").run(t.id);
    }
  });

  caso("Codex sem cota: claude_gratis não troca para codex e recebe nova estratégia", async () => {
    const cx = await nova({ executor: "codex" });
    evento(cx.id, "erro", "You've hit your usage limit. Upgrade to Pro", base + 20 * min);
    db.prepare("UPDATE tasks SET estado='falhou' WHERE id=?").run(cx.id);
    assert.equal(codexSemCota(base + 20 * min), true);
    const t = await nova();
    assert.equal((await verificar(t, 21)).acao, "trocar");
    assert.equal(getTask(t.id).executor, "claude_gratis");
    assert.match(getTask(t.id).objetivo, /\[NOVA ESTRATEGIA\]/);
    assert.equal(codexSemCota(base + 8 * 60 * min), false, "cota volta a ser considerada após 6 h");
    db.prepare("UPDATE tasks SET estado='cancelada' WHERE id=?").run(t.id);
  });

  caso("sem tentativas disponíveis não troca executor fora da fila", async () => {
    const t = await nova();
    db.prepare("UPDATE tasks SET tentativas=max_tentativas+1 WHERE id=?").run(t.id);
    assert.equal((await verificar(t, 15)).acao, "trocar");
    assert.equal(getTask(t.id).estado, "interrompida");
    assert.equal(getTask(t.id).executor, "claude_gratis");
    assert.equal(eventos(t.id, "troca_executor").length, 0);
  });

  for (const c of casos) {
    try { await c.fn(); console.log("PASSOU " + c.nome); }
    catch (e) { falhas++; console.log("FALHOU " + c.nome + " — " + e.message); }
    finally {
      // Tarefas de teste são inseridas diretamente; nenhum processo externo foi iniciado.
      db.prepare("UPDATE tasks SET estado='cancelada' WHERE estado IN ('fila','recebida','executando','aguardando_execucao')").run();
    }
  }
} catch (e) {
  falhas++;
  console.log("FALHOU preparação do teste — " + e.stack);
} finally {
  try { db?.close(); } catch {}
  // Apenas a pasta criada por mkdtemp neste teste pode ser removida.
  const raiz = path.resolve(os.tmpdir());
  const alvo = path.resolve(tmp);
  if (path.dirname(alvo) === raiz && path.basename(alvo).startsWith("jays-supervisor-")) {
    fs.rmSync(alvo, { recursive: true, force: true });
  }
}
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
