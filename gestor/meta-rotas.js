import { readFileSync } from 'node:fs';
import { achar, catalogo, interpretar } from './fabrica.js';
import { contextoMeta } from './meta-experiencia.js';
import { jsonLocal, normalizar } from './meta.js';

export const arquivoPromptMeta = new URL('./meta-prompt.txt', import.meta.url);
export const lerPromptMeta = () => readFileSync(arquivoPromptMeta, 'utf8');

const operacoes = new Set(['criar', 'melhorar', 'corrigir', 'usar', 'testar', 'lista', 'detalhar', 'reverter', 'equipe']);
const pedidoNatural = /\b(?:quero|preciso|cria|crie|monte|programe|construa|faça|criar|ajust[ea]|corrig[ea]|melhor[ea]|rod[ea]|chame|use|execute|teste|revert[ea]|deveria|consegue|pode)\b/i;
const metaAssunto = /\b(?:agentes?|assistentes?|especialistas?|fluxo|equipe)\b/i;
const pergunta = /^(?:como|por que|o que|qual a diferen[cç]a|explique|me explica|d[aá] para|[eé] poss[ií]vel)\b/i;

export async function rotaMeta(texto, { conversa, signal, modo, onState, anexo }) {
  if (!texto.trim()) return null;
  const ctx = contextoMeta(conversa);
  const direta = interpretar(texto);
  if (direta) return direta;

  const limpo = texto.trim().replace(/^(?:gestor|por favor)[, :]+/i, '');
  const corrigir = limpo.match(/^(?:o resultado (?:correto |esperado )?(?:é|deveria ser)|a sa[ií]da (?:correta )?é|deveria (?:dar|retornar))\s+(.+)$/is);
  if (corrigir && ctx.agente) return { acao: 'corrigir', nome: ctx.agente, esperado: corrigir[1].trim() };
  const retomar = limpo.match(/^(?:agora |então )?(?:rode?|execute|use|teste|ajuste|melhore|corrija)\s+(?:ele|ela|esse agente|essa equipe)(?:\s*[:,]\s*|\s+com\s+|\s+para\s+)?(.*)$/is);
  if (retomar && ctx.agente) {
    const acao = /^\s*(?:agora |então )?teste/i.test(limpo) ? 'testar'
      : /^\s*(?:agora |então )?(?:ajuste|melhore)/i.test(limpo) ? 'melhorar'
      : /^\s*(?:agora |então )?corrija/i.test(limpo) ? 'corrigir' : 'usar';
    return { acao, nome: ctx.agente, objetivo: retomar[1].trim() };
  }
  const descreveFuncao = /^(?:para\b|(?:ele|ela) (?:deve|precisa|vai)|quero que (?:ele|ela)|tem que|a fun[cç][aã]o|(?:extrair|classificar|somar|organizar|ordenar|filtrar|resumir|converter|contar)\b)/i;
  if (ctx.rascunho && descreveFuncao.test(limpo) && !pergunta.test(limpo)) {
    const objetivo = limpo.replace(/^(?:para |(?:ele|ela) (?:deve|precisa|vai) |quero que (?:ele|ela) |tem que )/i, '');
    return { ...ctx.rascunho, objetivo };
  }
  const fatos = catalogo().slice(-40).map(a => a.nome);
  const conhecido = fatos.find(nome => normalizar(limpo).includes(normalizar(nome)));
  if (anexo && (conhecido || ctx.agente)) return { acao: 'usar', nome: conhecido || ctx.agente, objetivo: limpo };
  if (pergunta.test(limpo) && !/\b(?:pra mim|para mim|pode (?:criar|montar))\b/i.test(limpo)) return null;
  if (!pedidoNatural.test(limpo) || (modo !== 'meta' && !metaAssunto.test(limpo) && !conhecido)) return null;

  onState?.('executando', 'Interpretando o pedido');
  const spec = await jsonLocal(
    lerPromptMeta(),
    { mensagem: limpo.slice(0, 2200), agentesDisponiveis: fatos, agenteDiscutido: ctx.agente }, signal, 400
  );
  if (!operacoes.has(spec.acao)) return null;
  if (['criar', 'equipe'].includes(spec.acao) && !metaAssunto.test(limpo) && modo !== 'meta') return null;
  let nome = String(spec.nome ?? '').trim();
  // Um nome que a pessoa não escreveu é palpite do modelo, muitas vezes de um agente que já existe.
  if (spec.acao === 'criar' && !normalizar(limpo).includes(normalizar(nome))) nome = '';
  if (!['criar', 'equipe', 'lista'].includes(spec.acao) && !achar(nome)) {
    return { acao: 'desambiguar' };
  }
  const objetivo = spec.acao === 'usar' ? String(spec.objetivo ?? '') : preservarTestes(limpo, String(spec.objetivo ?? ''));
  const esperado = String(spec.esperado ?? '').trim();
  return { acao: spec.acao, nome, objetivo, ...((esperado && spec.acao === 'corrigir') ? { esperado } : {}) };
}

function preservarTestes(texto, objetivo) {
  const testes = texto.match(/(?:^|\n)(?:teste|exemplo)\s*:[^\n]+=>[^\n]+/gi);
  if (!testes?.length || /=>/.test(objetivo)) return objetivo;
  return objetivo + '\n' + testes.map(x => x.trim()).join('\n');
}
