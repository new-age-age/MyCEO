// Pesquisa pelo chat vai ao Claude Code só para leitura; o que altera arquivos pede autorização. Não abre o Claude.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'jays-teste-leitura-'));
process.env.GESTOR_DATA_DIR = dados;
process.env.GESTOR_SEM_MONITOR = '1';
const {db} = await import('../gestor/db.js');
const {upsertProject} = await import('../gestor/memory.js');
const {listApprovals, setPolicy} = await import('../gestor/permissions.js');
const {ARGS_LEITURA, createTask, cancelTask, soLeitura} = await import('../gestor/tasks.js');
const {comandoLocal} = await import('../gestor/rotas.js');
const {agendaLocal} = await import('../gestor/automations.js');
const {pedeAgendamento} = await import('../gestor/brain.js');
const {execTool} = await import('../gestor/tools.js');
try {
  const pasta = path.join(dados, 'afiliados');
  fs.mkdirSync(pasta);
  upsertProject({nome: 'ClaudeAfiliados', caminho: pasta});

  for (const frase of ['Pesquise as regras de afiliados do Yahoo', 'Peça ao Claude para analisar os afiliados', 'Claude Code, liste os produtos dos afiliados']) {
    const [nome, a] = comandoLocal(frase);
    assert.deepEqual([nome, a.executor, a.leitura, a.diretorio], ['tarefa_criar', 'claude', true, pasta], frase);
  }
  for (const frase of ['Crie um arquivo teste.txt', 'Peça ao Claude para corrigir o app', 'Pesquise os preços e salve numa planilha', 'Peça ao Claude para revisar e publicar o vídeo']) {
    const [nome, a] = comandoLocal(frase);
    assert.deepEqual([nome, a.leitura], ['tarefa_criar', undefined], frase);
  }
  for (const frase of ['Crie um agente que pesquise preços', 'Oi, tudo bem?', 'Analise isso?', 'O Claude é bom?']) assert.equal(comandoLocal(frase), null, frase);
  console.log('PASSOU o chat separa pesquisa, alteração e conversa');

  assert.ok(!/Bash|PowerShell|Edit|Write|bypass|acceptEdits/.test(ARGS_LEITURA.join(' ')));
  assert.ok(ARGS_LEITURA.includes('--restricted') && ARGS_LEITURA.includes('--strict-mcp-config'));
  const t = createTask({executor: 'claude', objetivo: 'Pesquise algo', leitura: true});
  cancelTask(t.id);
  assert.ok(soLeitura(t) && t.diretorio.startsWith(dados));
  assert.throws(() => createTask({executor: 'claude', objetivo: 'x', leitura: true, verificacao: 'del x'}), /só de leitura/);
  assert.throws(() => createTask({executor: 'codex', objetivo: 'x', leitura: true}), /só de leitura/);
  console.log('PASSOU a tarefa de leitura nasce sem ferramenta de escrita');

  for (const a of [{executor: 'claude', objetivo: 'altere'}, {executor: 'codex', objetivo: 'altere', leitura: true}, {executor: 'claude', objetivo: 'altere', leitura: true, verificacao: 'del x'}])
    assert.ok((await execTool('tarefa_criar', a)).aguardando, JSON.stringify(a));
  assert.equal(listApprovals().length, 3);
  setPolicy('executores', 'negar');
  assert.match((await execTool('tarefa_criar', {executor: 'claude', objetivo: 'leia', leitura: true})).conteudo, /NEGADO/);
  console.log('PASSOU o que altera espera autorização e o bloqueio geral vale');

  for (const frase of ['Todo dia às 9h, revise os afiliados', 'Crie a revisão diária dos afiliados às 9h']) {
    assert.ok(pedeAgendamento(frase), frase);
    const [nome, a] = agendaLocal(frase);
    assert.equal(nome, 'automacao_criar', frase);
    assert.deepEqual(a.agenda, {tipo: 'diario', hora: '09:00'});
    assert.deepEqual(a.acao, {tipo: 'tarefa', executor: 'claude', leitura: true, diretorio: pasta});
    const r = await execTool(nome, a);
    assert.ok(r.aguardando, r.conteudo);
  }
  assert.equal(agendaLocal('Todo dia às 9h, me lembre de revisar as vendas')[1].acao.tipo, 'lembrete');
  assert.equal(db.prepare('SELECT count(*) n FROM automations').get().n, 0);
  console.log('PASSOU a revisão diária é só leitura e nasce com autorização');
  console.log('CLAUDE_LEITURA 4/4');
} finally {
  await new Promise(r => setTimeout(r, 200)); // a fila acorda depois do cancelamento
  db.close();
  fs.rmSync(dados, {recursive: true, force: true, maxRetries: 3});
}
