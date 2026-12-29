import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from './permissions.js';

const workspace = fileURLToPath(new URL('../workspace/', import.meta.url));
export async function lerAnexoLocal(id, nome, { maxBytes = 24000, maxChars = 7800 } = {}) {
  if (decide('leitura') !== 'auto') throw Error('A política de leitura do Jays não permite abrir o anexo automaticamente.');
  if (!/^(?:gestor|local-[\da-f-]{36})$/.test(id)) throw Error('Agente inválido.');
  if (typeof nome !== 'string' || !/^\d{13}_[^/\\:\x00]{1,190}\.(txt|csv|tsv|json|md)$/i.test(nome)) {
    throw Error('Use o clipe do Jays para enviar um arquivo TXT, CSV, TSV, JSON ou Markdown.');
  }
  const realWorkspace = await fs.realpath(workspace);
  const dir = path.resolve(realWorkspace, id);
  const arq = path.join(dir, nome);
  if (await fs.realpath(dir) !== dir || await fs.realpath(arq) !== arq) {
    throw Error('Abra um arquivo enviado diretamente a este agente.');
  }
  const stat = await fs.lstat(arq);
  if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw Error('Envie um arquivo de texto de até ' + Math.round(maxBytes / 1000) + ' KB.');
  const bytes = await fs.readFile(arq);
  let texto;
  try {
    texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Error('Salve o arquivo em UTF-8 antes de anexar.');
  }
  if (!texto.trim() || texto.length > maxChars || texto.includes('\x00')) throw Error('O arquivo precisa ter de 1 a ' + maxChars.toLocaleString('pt-BR') + ' caracteres de texto.');
  return texto;
}
