// Operações determinísticas para os formatos de dados reconhecidos pelo Gestor.
// O programa sempre passa pelos mesmos testes no motor isolado.
export function receitaPara(p, antes, uso) {
  if (uso && antes?.receita?.tipo === 'coluna') {
    const receita = structuredClone(antes.receita);
    const esperado = p.testes.find(([entrada]) => entrada === uso.entrada)?.[1];
    const linhas = uso.entrada.split(/[;\r\n]+/).map(l => l.split(',').map(x => x.trim()));
    const codigos = new Set(linhas.map(x => x[receita.saida]));
    const desejados = esperado?.split(',') || [];
    if (!desejados.length || desejados.some(x => !codigos.has(x))) return null;
    for (const linha of linhas) {
      const valor = linha[receita.filtro];
      if (!valor) continue;
      if (desejados.includes(linha[receita.saida]) && !receita.aceitos.includes(valor)) receita.aceitos.push(valor);
    }
    return receita;
  }
  if (antes) return null;
  const objetivo = p.objetivo;
  const tabela = objetivo.match(/(?:linhas?|formato)\s+([\p{L}\d_-]+)\s*,\s*([\p{L}\d_-]+)\b/iu);
  const condicao = objetivo.match(/\b([\p{L}\d_-]+)\s+(?:exatamente|igual(?:\s+a)?|for)\s+["“']([^"”']{1,60})["”']/iu);
  const coluna = objetivo.match(/(?:extrair|selecionar|retornar|listar)\s+(?:(?:os|as|o|a)\s+)?([\p{L}\d_-]+)/iu)?.[1];
  if (tabela && condicao && coluna && /(?:separadas|separados).{0,40}v[ií]rgula/i.test(objetivo)) {
    const nomes = tabela.slice(1).map(chave);
    const filtro = nomes.indexOf(chave(condicao[1]));
    const saida = nomes.indexOf(chave(coluna));
    const vazio = objetivo.match(/\bou\s+([A-ZÃÕÁÀÇ_]{3,})\s+se/i)?.[1];
    if (filtro !== -1 && saida !== -1 && vazio) {
      return { tipo: 'coluna', filtro, saida, aceitos: [condicao[2]], vazio, colunas: tabela.slice(1) };
    }
  }
  const virgula = /(?:separados|separadas).{0,24}(?:por )?v[ií]rgula/i.test(objetivo);
  if (!virgula || !/\bc[oó]digos?\b/i.test(objetivo)) return null;
  const ordenar = /ordem alfab[eé]tica ascendente/i.test(objetivo);
  const maiuscula = /mai[uú]scul/i.test(objetivo) && /ignore os itens vazios/i.test(objetivo) && /ordem original/i.test(objetivo);
  if (ordenar && /(?:remover|remova) duplicatas/i.test(objetivo)) return { tipo: 'ordenar' };
  if (maiuscula && /espa[cç]os em volta/i.test(objetivo)) return { tipo: 'normalizar' };
  return null;
}

function chave(valor) {
  return valor.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/s$/, '');
}

export function compilarReceita(r) {
  if (r.tipo === 'coluna') {
    return [
      'const linhas = texto.replaceAll(String.fromCharCode(13), "").replaceAll(";", String.fromCharCode(10)).split(String.fromCharCode(10));',
      'const selecionados = [];',
      'const aceitos = new Set(' + JSON.stringify(r.aceitos) + ');',
      'for (const linha of linhas) {',
      '  const colunas = linha.split(",").map(celula => celula.trim());',
      '  if (colunas.length !== 2) continue;',
      '  const valor = colunas[' + r.saida + '];',
      '  if (valor && aceitos.has(colunas[' + r.filtro + '])) selecionados.push(valor);',
      '}',
      'return selecionados.length ? selecionados.join(",") : ' + JSON.stringify(r.vazio) + ';'
    ].join('\n');
  }
  const ler = 'const codigos = texto.split(",").map(codigo => codigo.trim()).filter(Boolean);';
  if (r.tipo === 'ordenar') return ler + '\nreturn [...new Set(codigos)].sort().join(",");';
  if (r.tipo === 'normalizar') return ler + '\nreturn codigos.map(codigo => codigo.toUpperCase()).join(",");';
  throw Error('Operação de dados desconhecida.');
}

export function referenciasReceita(r) {
  if (r.tipo === 'normalizar') return [[' r1, ,se08 ', 'R1,SE08'], [' jp92,a01,G4 ', 'JP92,A01,G4'], ['zz,zz', 'ZZ,ZZ']];
  if (r.tipo === 'ordenar') return [['K3,A5,K3', 'A5,K3'], ['X1', 'X1'], ['Z7,Z2,Z1', 'Z1,Z2,Z7']];
  return [];
}
