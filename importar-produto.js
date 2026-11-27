// importar‑produto.js
import fs from 'fs';
import * as path from 'path';

// caminho do markdown gerado pelo firecrawl
const mdPath = path.join(
  'C:/Users/JU/Downloads/jays-co-v4/claude-office/jayfine_home.md'
);

if (!fs.existsSync(mdPath)) {
  console.error('Arquivo markdown não encontrado:', mdPath);
  process.exit(1);
}

const md = fs.readFileSync(mdPath, 'utf8');

// extrair categorias (títulos nível 2 – “## …”)
const categorias = [...md.matchAll(/^##\s+(.+)$/gm)].map(m => m[1]);

if (categorias.length === 0) {
  console.log('Nenhuma categoria encontrada no markdown.');
  process.exit(0);
}

// usar a primeira categoria como exemplo
const primeira = categorias[0];
console.log('🔎 Buscar fornecedor para a categoria:', primeira);

// *** aqui você integraria a API do DSers/Oberlo para importar o produto ***
// exemplo placeholder:
console.log('⚙️ (chamada API do fornecedor seria inserida aqui)');
