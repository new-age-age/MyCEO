import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'jays-teste-retorno-'));
process.env.GESTOR_DATA_DIR = dados;
process.env.GESTOR_SEM_MONITOR = '1';
const {db} = await import('../gestor/db.js');
const {construir, usar, hashCodigo} = await import('../gestor/meta.js');
const {SEM_RETORNO, executar} = await import('../gestor/motor/executar.js');
const corpo = "var texto = texto.replace(/[,;]/g, ' ').split(' ').map(function(item) { return parseInt(item); }).reduce(function(acc, num) { return acc + num; }, 0);";
const testes = [['41,103,-10', '134'], ['17;23;100', '140'], ['-6,4', '-2']];
const perfil = nome => ({id: nome, nome, versao: 1, objetivo: 'Some os inteiros separados por vírgula ou ponto e vírgula.', requisitos: [], procedimento:'Somar e devolver o número.', testes, fontes: ['usuário', 'usuário', 'usuário']});
const gerar = codigo => async () => JSON.stringify({codigo, correcao:''});
const contexto = () => ({signal: AbortSignal.timeout(15000)});
try {
  assert.deepEqual(await executar(corpo,['41,103,-10']), [{erro: SEM_RETORNO}]);
  console.log('PASSOU o motor explica a ausência de retorno');
  let gravado;
  await construir({p:perfil('Soma'), ctx:contexto(), ativar: (p, _antigo, d) => {gravado = {...p}; assert.equal(d.tentativas.length, 1); assert.equal(d.tentativas[0].codigoBruto, corpo);}}, gerar(corpo));
  assert.match(gravado.codigo, /return texto;$/);
  assert.equal(gravado.hash, hashCodigo(gravado.codigo));
  assert.equal(await usar(gravado, '747,-20,5', undefined, () => {}), '732');
  assert.equal(await usar(gravado, '152,-47;25', undefined, () => {}), '130');
  console.log('PASSOU o caso real e as duas entradas inéditas');
  await assert.rejects(construir({p:perfil('Errado'), ctx:contexto(), ativar: () => assert.fail('Correção incorreta ativada'),}, gerar("var texto = '99';")), /reprovaram/);
  console.log('PASSOU o código que diverge dos testes continua reprovado');
  const normal = 'return texto.split(/[,;]/).reduce((s, x) => s + Number(x), 0);';
  let preservado;
  await construir({p:perfil('Normal'), ctx:contexto(), ativar: p => {preservado = p.codigo;}}, gerar(normal));
  assert.equal(preservado,normal);
  console.log('PASSOU o código que devolve o resultado fica intacto');
  for (const [forma, codigo] of [
    ['função não chamada', 'function somar(s) { return s.split(/[,;]/).reduce((a, x) => a + Number(x), 0); }'],
    ['arrow não chamada', 'const somar = s => s.split(/[,;]/).reduce((a, x) => a + Number(x), 0);'],
    ['expressão solta', 'texto.split(/[,;]/).reduce((a, x) => a + Number(x), 0);']
  ]) {
    let ativo;
    await construir({p:perfil(forma), ctx:contexto(), ativar: p => {ativo = {...p};}}, gerar(codigo));
    assert.equal(await usar(ativo, '9,-4', undefined, () => {}), '5', forma);
  }
  console.log('PASSOU função não chamada e expressão solta');
  const pedidos = [];
  await assert.rejects(construir({p:perfil('Divergente'), ctx:contexto(), ativar: () => assert.fail('Código errado ativado')},
    async m => {pedidos.push(m[1].content); return JSON.stringify({codigo:"'99'", correcao:''});}), /reprovaram/);
  assert.equal(JSON.parse(pedidos[1]).divergencia.resposta, '99');
  console.log('PASSOU a nova tentativa recebe a saída obtida');
  assert.deepEqual(await executar('return texto.split(" ").length;', ['a '.repeat(359999) + 'a']), [{texto: '360000'}]);
  assert.equal((await executar('return texto.toUpperCase();', ['a'.repeat(9000)]))[0].texto.length, 9000);
  assert.match((await executar('while(true){}', ['a']))[0].erro, /interrupted/);
  assert.throws(() => executar('return 1;', ['a'.repeat(720001)]), /limite/);
  console.log('PASSOU entradas longas dentro do limite');
  process.env.GESTOR_LLM_FAKE = '1';
  const {configureLLM} = await import('../gestor/llm.js');
  const {enviarMissao, obterMissao} = await import('../gestor/meta-missoes.js');
  configureLLM({vozLocal:{enabled:true, model:'falso', baseUrl:'http://127.0.0.1:9/v1'}});
  db.prepare('INSERT INTO especialistas VALUES (?, ?, 1, ?, ?, ?)').run('pares', 1, JSON.stringify({...perfil('pares'), codigo:'return "0";'}), '[]', 1);
  globalThis.fetch = async (_url, {body}) => {
    const sistema = JSON.parse(body).messages[0].content;
    const content = sistema.startsWith('Escolha um agente') ? '{"id":"pares","tipo":"usar"}'
      : sistema.startsWith('Compare a tarefa') ? '{"mesma":false}' : 'sem plano';
    return Response.json({choices:[{message:{content}}]});
  };
  let missao = await enviarMissao({objetivo:'Conte as palavras.', dados:'a b c'});
  for (let i = 0; i < 100 && !['concluida','falha'].includes(missao.estado); i++) {
    await new Promise(r => setTimeout(r, 50));
    missao = obterMissao(missao.id);
  }
  assert.equal(missao.estado, 'falha');
  assert.ok(missao.etapas.some(e => e.nome === 'Rever atribuição'));
  assert.ok(!missao.etapas.some(e => e.nome.startsWith('Executar com')));
  console.log('PASSOU a missão não usa agente que não cumpre o objetivo');
  console.log('META_RETORNO 8/8');
} finally {
  db.close();
  fs.rmSync(dados, {recursive: true, force: true, maxRetries: 3});
}
