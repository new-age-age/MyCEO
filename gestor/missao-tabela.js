const limites = { linhas: 15000, colunas: 48 };
export const chave = texto => String(texto ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

// Lê também CSV exportado pelo Excel com CRLF, aspas dobradas e linhas dentro de um campo.
function separar(texto, separador) {
  let linhas = [], linha = [], campo = '', aspas = false, fechou = false;
  const celula = () => { linha.push(campo); campo = ''; fechou = false; };
  const registro = () => {
    celula();
    if (linha.some(v => v.trim())) linhas.push(linha);
    linha = [];
    if (linhas.length > limites.linhas + 1) throw Error('Use até 15.000 registros por arquivo.');
  };
  for (let indice = 0; indice < texto.length; indice++) {
    const c = texto[indice];
    if (aspas) {
      if (c === '"' && texto[indice + 1] === '"') { campo += '"'; indice++; }
      else if (c === '"') { aspas = false; fechou = true; }
      else campo += c;
    } else if (c === separador) {
      celula();
      if (linha.length >= limites.colunas) throw Error('Use até 48 colunas.');
    } else if (c === '\n' || c === '\r') {
      registro();
      if (c === '\r' && texto[indice + 1] === '\n') indice++;
    } else if (c === '"' && !campo && !fechou) {
      aspas = true;
    } else {
      if (fechou || c === '"') throw Error('As aspas da tabela estão incompletas.');
      campo += c;
    }
  }
  if (aspas) throw Error('Há uma célula com aspas abertas no fim do arquivo.');
  if (campo || linha.length || fechou) registro();
  return linhas;
}

export function lerTabela(texto, obrigatoria = false) {
  if (typeof texto !== 'string') return null;
  const bruto = texto.replace(/^\uFEFF/, '');
  if (!bruto.includes('\n') && !bruto.includes('\r')) {
    if (obrigatoria) throw Error('O CSV precisa de um cabeçalho e ao menos uma linha de dados.');
    return null;
  }
  const candidatos = [];
  for (const separador of [',', ';', '\t']) {
    try {
      const [cabecalho, ...dados] = separar(bruto, separador);
      if (!cabecalho || cabecalho.length < 2 || !dados.length || !cabecalho.some(c => /\p{L}/u.test(c))) continue;
      const colunas = cabecalho.map(c => c.trim());
      const nomes = colunas.map(chave);
      if (nomes.some(x => !x || x.length > 96) || new Set(nomes).size !== nomes.length) continue;
      if (dados.some(r => r.length !== colunas.length)) continue;
      candidatos.push({ separador, colunas, dados });
    } catch {}
  }
  candidatos.sort((a,b) => b.colunas.length - a.colunas.length);
  if (candidatos[0]) return candidatos[0];
  if (obrigatoria) throw Error('Não consegui ler a tabela. Confira se o cabeçalho é único e as linhas têm o mesmo número de campos.');
  return null;
}

const requerido = {
  filtros: /\b(?:filtr(?:e|ar)|separe|somente|apenas os registros)\b/i,
  ordem: /\b(?:orden(?:e|ar|ados?|a[cç][aã]o)|ordem (?:crescente|decrescente|alfab[eé]tica)|alfabeticamente)\b/i,
  unicos: /(?:duplic(?:at|ad)|repetid|deduplic|sem repeti)/i,
  total: /(?:som[ae] |somar|soma dos|calcule o total|totalize)/i
};

export function amostrarTabela(tabela) {
  // Um vocabulário pequeno ajuda a resolver categorias mesmo em arquivos extensos.
  return tabela.colunas.slice(0,32).map((coluna, i) => {
    const valores = new Set();
    for (const linha of tabela.dados) {
      const valor = linha[i].trim();
      if (valor && valor.length <= 36) valores.add(valor);
      if (valores.size > 8) return { coluna, exemplo: tabela.dados[0][i].slice(0,40) };
    }
    return { coluna, valores: [...valores] };
  });
}

export function prepararPlano(plan, tabela, objetivo) {
  const nomes = new Map(tabela.colunas.map((c, i) => [chave(c), i]));
  const consultar = nome => {
    const i = nomes.get(chave(nome));
    if (i === undefined) throw Error('Coluna desconhecida: ' + String(nome).slice(0, 75));
    return i;
  };
  const conjunto = lista => [...new Set(lista.map(consultar))];
  const filtros = (Array.isArray(plan.filtros) ? plan.filtros : []).map(f => {
    if (!f || !Array.isArray(f.valores) || !f.valores.length || f.valores.length > 16) throw Error('Filtro sem valores claros.');
    return { coluna: consultar(f.coluna), valores: [...new Set(f.valores.map(chave))] };
  });
  const unicos = conjunto(Array.isArray(plan.unicos) ? plan.unicos : []);
  const ordem = (Array.isArray(plan.ordem) ? plan.ordem : []).map(o => {
    if (!['asc','desc'].includes(o?.direcao)) throw Error('Informe asc ou desc para a ordem.');
    return { coluna: consultar(o.coluna), direcao: o.direcao };
  });
  const mostrar = conjunto(Array.isArray(plan.colunas) && plan.colunas.length ? plan.colunas : tabela.colunas);
  const total = plan.total ? consultar(plan.total) : null;
  if (filtros.length > 4 || ordem.length > 4) throw Error('A missão aceita até quatro filtros e quatro critérios de ordem.');
  if (requerido.filtros.test(objetivo) && !filtros.length) throw Error('O objetivo pede filtro, mas o plano não contém nenhum.');
  if (requerido.ordem.test(objetivo) && !ordem.length) throw Error('O objetivo pede ordenação.');
  if (requerido.unicos.test(objetivo) && !unicos.length) throw Error('O objetivo pede para remover duplicados.');
  if (requerido.total.test(objetivo) && total === null) throw Error('O objetivo pede uma soma. Selecione a coluna numérica.');
  if (/\bdecrescente\b/i.test(objetivo) && ordem[0]?.direcao !== 'desc') throw Error('A primeira ordenação precisa ser decrescente.');
  if (/\bcrescente\b/i.test(objetivo) && ordem[0]?.direcao !== 'asc') throw Error('A primeira ordenação precisa ser crescente.');
  if (/\b(?:s[oó]|somente|apenas) (?:as )?colunas?\b/i.test(objetivo) && mostrar.length === tabela.colunas.length) {
    throw Error('Selecione as colunas pedidas para o resultado.');
  }
  const objetivoComparavel = chave(objetivo);
  const semElementoIndicado = filtros.some(f => f.valores.some(v => !v || !objetivoComparavel.includes(v)));
  if (semElementoIndicado) throw Error('Use nos filtros apenas valores indicados no objetivo, na grafia da tabela.');
  const formato = plan.formato === 'json' ? 'json' : plan.formato === 'texto' ? 'texto' : 'csv';
  return { filtros, unicos, ordem, mostrar, total, formato };
}

const confere = (linha, filtros) => filtros.every(f => f.valores.includes(chave(linha[f.coluna])));
const grupo = (linha, colunas) => JSON.stringify(colunas.map(c => linha[c].trim()));
const natural = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
function comparar(a,b,ordem) {
  for (const o of ordem) {
    const n = natural.compare(a[o.coluna].trim(), b[o.coluna].trim());
    if (n) return o.direcao === 'asc' ? n : -n;
  }
  return 0;
}

function decimalCelula(celula) {
  const raw = celula.trim().replace(/^[¥￥]\s*/, '');
  if (/^[+-]?\d+(?:[.,]\d{1,6})?$/.test(raw)) return Number(raw.replace(',', '.'));
  if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d{1,6}$/.test(raw)) return Number(raw.replaceAll('.', '').replace(',', '.'));
  throw Error('Há um valor inválido na coluna de soma: ' + celula.slice(0, 44));
}

function paraCsv(colunas, linhas, separador) {
  const celula = x => {
    const seguro = /^[=+@]|^-(?!\d)|^[\t\r\n]/.test(x) && !/^[+-]?\d+(?:[.,]\d+)?$/.test(x) ? "'" + x : x;
    return seguro.includes(separador) || /["\r\n]/.test(seguro) ? '"' + seguro.replaceAll('"','""') + '"' : seguro;
  };
  return [colunas, ...linhas].map(r => r.map(celula).join(separador)).join('\r\n') + '\r\n';
}

export function executarTabela(tabela, plan, informar = () => {}) {
  const original = tabela.dados;
  const filtrado = original.filter(r => confere(r, plan.filtros));
  informar('Filtrar dados', filtrado.length + ' de ' + original.length + ' registros');
  const chaves = new Set();
  const unicos = plan.unicos.length ? filtrado.filter(r => {
    const id = grupo(r, plan.unicos);
    if (chaves.has(id)) return false;
    chaves.add(id);
    return true;
  }) : filtrado;
  if (plan.unicos.length) informar('Eliminar duplicados', (filtrado.length - unicos.length) + ' removidos');
  const ordenados = plan.ordem.length ? unicos.slice().sort((a,b) => comparar(a,b,plan.ordem)) : unicos;
  if (plan.ordem.length) informar('Ordenar registros', ordenados.length + ' registros ordenados');

  // Confere a cobertura, a unicidade e a ordem contra a origem antes da entrega.
  const conjunto = new Set(ordenados);
  const gruposOriginais = plan.unicos.length ? new Set(filtrado.map(r => grupo(r, plan.unicos))) : null;
  const gruposObtidos = plan.unicos.length ? new Set(ordenados.map(r => grupo(r, plan.unicos))) : null;
  const esperado = gruposOriginais?.size ?? filtrado.length;
  const cobertura = gruposOriginais ? gruposOriginais.size === gruposObtidos.size
    && [...gruposOriginais].every(g => gruposObtidos.has(g)) : filtrado.every(r => conjunto.has(r));
  const valido = esperado === conjunto.size && conjunto.size === ordenados.length && cobertura
    && ordenados.every((r,i) => confere(r, plan.filtros) && (i === 0 || comparar(ordenados[i-1],r,plan.ordem) <= 0));
  if (!valido) throw Error('O resultado divergiu da conferência dos registros.');
  const total = plan.total === null ? null : Number(ordenados.reduce((s, r) => s + decimalCelula(r[plan.total]), 0).toFixed(6));
  if (total !== null && (!Number.isFinite(total) || Math.abs(total) > Number.MAX_SAFE_INTEGER)) throw Error('O total excede a precisão disponível.');
  const colunas = plan.mostrar.map(i => tabela.colunas[i]);
  const linhas = ordenados.map(r => plan.mostrar.map(c => r[c]));
  const separador = tabela.separador === '\t' ? ',' : tabela.separador;
  const texto = plan.formato === 'json'
    ? JSON.stringify(linhas.map(r => Object.fromEntries(colunas.map((c,i) => [c,r[i]]))), null, 2)
    : plan.formato === 'texto' ? [colunas, ...linhas].map(r => r.join(' | ')).join('\n') : paraCsv(colunas, linhas, separador);
  informar('Conferir saída', linhas.length + ' registros conferidos na origem');
  return {
    arquivo: 'resultado.' + (plan.formato === 'texto' ? 'txt' : plan.formato),
    texto, colunas, linhas: linhas.length, total,
    resumo: linhas.length + ' registros entregues.' + (total !== null ? ' Total de ' + total.toLocaleString('pt-BR') + '.' : '')
  };
}
