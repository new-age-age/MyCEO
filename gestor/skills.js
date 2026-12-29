// ============================================================
// Gestor — biblioteca de competências dinâmicas (Agency Agents)
// Fonte: https://github.com/msitarzewski/agency-agents (MIT)
// O Gestor continua UM agente: as especialidades são instruções/metodologias
// carregadas sob demanda (no máximo 2 por turno, condensadas), nunca agentes paralelos.
// ============================================================
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { db, ftsQuery } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILLS_DIR = path.join(__dirname, "..", "skills", "agency-agents");
const IGNORAR = new Set(["examples", "scripts", "integrations", ".github"]);

// Assuntos em português → competências (ids = nome do arquivo sem .md).
// A ordem importa: a primeira competência do tema é a principal.
const TEMAS = [
  { tema: "Estratégia de negócios", termos: ["negocio", "empresa", "estrategi", "oportunidade", "abrir", "empreend", "modelo de negocio", "posicionamento", "expansao", "concorr"], skills: ["business-strategist", "specialized-strategy-duel-agent", "specialized-chief-of-staff"] },
  { tema: "Finanças", termos: ["financ", "dinheiro", "lucro", "receita", "custo", "despesa", "caixa", "fluxo de caixa", "orcamento", "margem", "imposto", "preco", "precific", "investim", "roi", "payout", "iene", "dolar"], skills: ["finance-financial-analyst", "specialized-pricing-analyst", "chief-financial-officer", "finance-fpa-analyst", "finance-tax-strategist"] },
  { tema: "Pesquisa de mercado", termos: ["mercado", "pesquis", "tendencia", "trend", "demanda", "nicho", "publico", "cliente ideal", "concorrente", "benchmark"], skills: ["product-trend-researcher", "research-synthesist", "design-ux-researcher"] },
  { tema: "Gestão de projetos", termos: ["projeto", "prazo", "atrasad", "andamento", "cronograma", "planejament", "prioridad", "tarefa", "sprint", "entrega", "roadmap"], skills: ["project-manager-senior", "project-management-project-shepherd", "product-sprint-prioritizer"] },
  { tema: "Gestão executiva e operações", termos: ["operac", "processo", "rotina", "equipe", "gestao", "administr", "organiz", "produtividade", "secretari", "agenda", "compromisso"], skills: ["specialized-chief-of-staff", "operations-manager", "project-management-studio-operations"] },
  { tema: "Engenharia de software", termos: ["codigo", "programa", "bug", "erro", "corrig", "servidor", "api", "backend", "frontend", "deploy", "javascript", "python", "node", "refator", "banco de dados", "sql"], skills: ["engineering-senior-developer", "engineering-minimal-change-engineer", "engineering-code-reviewer", "engineering-backend-architect"] },
  { tema: "Arquitetura de sistemas", termos: ["arquitet", "sistema", "infraestrutura", "escalab", "integracao", "microservi", "desempenho", "performance", "memoria ram"], skills: ["engineering-software-architect", "engineering-backend-architect", "engineering-sre"] },
  { tema: "Aplicativos", termos: ["aplicativo", "app", "android", "iphone", "ios", "celular", "mobile", "pwa", "apk"], skills: ["engineering-mobile-app-builder", "engineering-mobile-release-engineer", "design-ux-architect"] },
  { tema: "IA e automação", termos: ["inteligencia artificial", "ia ", "agente", "llm", "modelo", "prompt", "automac", "automatiz", "robo", "bot", "workflow", "claude", "codex", "chatgpt"], skills: ["engineering-ai-engineer", "specialized-workflow-architect", "automation-governance-architect", "engineering-prompt-engineer"] },
  { tema: "Marketing digital", termos: ["marketing", "anuncio", "campanha", "trafego", "seo", "conteudo", "post", "instagram", "tiktok", "youtube", "viral", "clipe", "clipping", "views", "engajamento", "marca"], skills: ["marketing-growth-hacker", "marketing-social-media-strategist", "marketing-tiktok-strategist", "marketing-content-creator", "marketing-seo-specialist"] },
  { tema: "Vendas e negociação", termos: ["venda", "vender", "cliente", "proposta", "negocia", "fechar", "lead", "prospec", "funil", "oferta", "loja", "shopify", "ecommerce", "e-commerce"], skills: ["sales-deal-strategist", "sales-offer-lead-gen-strategist", "sales-proposal-strategist", "marketing-cross-border-ecommerce"] },
  { tema: "Produto", termos: ["produto", "funcionalidade", "feature", "mvp", "lancamento", "lancar", "usuario", "feedback"], skills: ["product-manager", "product-feedback-synthesizer", "engineering-rapid-prototyper"] },
  { tema: "Design", termos: ["design", "interface", "tela", "visual", "layout", "logo", "identidade visual", "ux", "ui", "cor", "sticker", "figurinha", "personagem"], skills: ["design-ui-designer", "design-ux-architect", "design-brand-guardian", "design-visual-storyteller"] },
  { tema: "Segurança", termos: ["seguranc", "senha", "invasao", "ataque", "vulnerab", "acesso nao autorizado", "golpe", "fraude", "privacidade", "credencial"], skills: ["security-architect", "security-appsec-engineer", "security-secrets-credential-engineer"] },
  { tema: "Controle de qualidade", termos: ["teste", "testar", "qualidade", "verific", "validar", "conferir", "revis", "funcionando"], skills: ["testing-reality-checker", "testing-evidence-collector", "engineering-code-reviewer"] },
  { tema: "Análise de dados", termos: ["dados", "analise", "metrica", "relatorio", "dashboard", "planilha", "kpi", "estatistic", "numero"], skills: ["engineering-data-engineer", "sales-pipeline-analyst", "testing-test-results-analyzer"] },
  { tema: "Japão e cultura", termos: ["japao", "japones", "line", "coconala", "booth", "yahoo", "mercari", "rakuten"], skills: ["specialized-cultural-intelligence-strategist", "marketing-cross-border-ecommerce"] },
];

// Termos PT → EN para a busca de reserva no catálogo (descrições em inglês)
const PT_EN = { negocio: "business", estrategia: "strategy", financas: "finance", vendas: "sales", marketing: "marketing", aplicativo: "app mobile", codigo: "code", seguranca: "security", teste: "testing qa", dados: "data analytics", projeto: "project", design: "design ui", automacao: "automation workflow", pesquisa: "research", produto: "product", contrato: "legal contract", juridico: "legal", contabilidade: "bookkeeping accounting", imposto: "tax", recrutamento: "recruitment hiring", rh: "hr onboarding", jogo: "game", video: "video", podcast: "podcast", email: "email", suporte: "support customer service", traducao: "translator", logistica: "supply chain", preco: "pricing", banco: "database", nuvem: "cloud", rede: "network", documento: "document", "e-commerce": "ecommerce", loja: "ecommerce store", treinamento: "training", saude: "healthcare" };

function parseFront(md) {
  const m = md.match(/^---\s*\n([\s\S]*?)\n---/);
  const out = {};
  if (m) for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, "");
  }
  return out;
}

export function indexSkills({ force = false } = {}) {
  const n = db.prepare("SELECT count(*) AS n FROM skills").get().n;
  if (n > 0 && !force) return n;
  if (!fs.existsSync(SKILLS_DIR)) return 0;
  db.exec("DELETE FROM skills; DELETE FROM skills_fts;");
  const ins = db.prepare("INSERT OR REPLACE INTO skills(id,nome,divisao,descricao,caminho,tamanho) VALUES(?,?,?,?,?,?)");
  const insF = db.prepare("INSERT INTO skills_fts(id,nome,divisao,descricao,corpo) VALUES(?,?,?,?,?)");
  const walk = (dir, div) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!IGNORAR.has(e.name) && !e.name.startsWith(".")) walk(full, div || e.name); continue; }
      if (!e.name.endsWith(".md") || !div) continue;
      const md = fs.readFileSync(full, "utf8");
      const fm = parseFront(md);
      if (!fm.name) continue;
      const id = e.name.replace(/\.md$/, "");
      const corpo = md.replace(/^---[\s\S]*?---/, "").slice(0, 6000);
      ins.run(id, fm.name, div, fm.description || "", path.relative(SKILLS_DIR, full), md.length);
      insF.run(id, fm.name, div, fm.description || "", corpo);
    }
  };
  walk(SKILLS_DIR, "");
  return db.prepare("SELECT count(*) AS n FROM skills").get().n;
}

const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// Seleciona competências para um texto. Retorna [{id,nome,tema,motivo}]
export function selectSkills(texto, max = 2) {
  const t = " " + norm(texto) + " ";
  if (/\b(trading|cripto\w*|mesa proprietaria|backtest\w*|quantitativ\w*|hypergrok|daviddtech)\b/.test(t)) {
    const ids = ["jays-hypergrok-desk-lead", "jays-daviddtech-quant-supervisor"];
    const selected = ids.map(id => db.prepare("SELECT id,nome FROM skills WHERE id=?").get(id)).filter(Boolean);
    if (selected.length === ids.length) return selected.slice(0,max).map(s => ({...s,tema:"Trading Division",motivo:"Competencias locais da mesa"}));
  }
  const pontos = [];
  for (const tema of TEMAS) {
    let hits = 0;
    for (const termo of tema.termos) {
      const re = new RegExp("(^|[^a-z0-9])" + norm(termo).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      if (re.test(t)) hits++;
    }
    if (hits) pontos.push({ tema, hits });
  }
  pontos.sort((a, b) => b.hits - a.hits);
  const out = [];
  const have = id => out.some(o => o.id === id);
  const exists = id => db.prepare("SELECT id,nome FROM skills WHERE id=?").get(id);
  // uma competência principal por tema, dos temas mais fortes
  for (const p of pontos) {
    for (const id of p.tema.skills) {
      const s = exists(id);
      if (s && !have(id)) { out.push({ id, nome: s.nome, tema: p.tema.tema }); break; }
    }
    if (out.length >= max) break;
  }
  return out;
}

// Busca no catálogo inteiro (ferramenta "competencias_buscar")
export function searchSkills(consulta, limite = 5) {
  let q = norm(consulta);
  for (const [pt, en] of Object.entries(PT_EN)) if (q.includes(pt)) q += " " + en;
  const fq = ftsQuery(q, 16);
  if (!fq) return [];
  try {
    return db.prepare(`SELECT s.id, s.nome, s.divisao, s.descricao FROM skills_fts f JOIN skills s ON s.id=f.id
      WHERE skills_fts MATCH ? ORDER BY bm25(skills_fts, 0, 4, 2, 3, 1) LIMIT ?`).all(fq, limite);
  } catch { return []; }
}

// Condensa o arquivo de uma especialidade: missão, regras críticas e processo
const cache = new Map();
export function loadSkill(id, maxChars = 1700) {
  const key = id + ":" + maxChars;
  if (cache.has(key)) return cache.get(key);
  const s = db.prepare("SELECT * FROM skills WHERE id=?").get(id);
  if (!s) return null;
  const md = fs.readFileSync(path.join(SKILLS_DIR, s.caminho), "utf8").replace(/^---[\s\S]*?---/, "");
  const secoes = md.split(/\n(?=## )/);
  const quero = [/core mission|mission/i, /critical rules|rules you must/i, /workflow|process/i, /success metrics/i];
  let corpo = "";
  for (const re of quero) {
    const sec = secoes.find(x => re.test(x.split("\n")[0]));
    if (!sec) continue;
    const limpo = sec.replace(/```[\s\S]*?```/g, "").replace(/\n{3,}/g, "\n\n").trim();
    corpo += limpo.slice(0, Math.floor(maxChars / 2.2)) + "\n";
    if (corpo.length > maxChars) break;
  }
  if (!corpo) corpo = md.slice(0, maxChars);
  const out = { id, nome: s.nome, divisao: s.divisao, descricao: s.descricao, texto: corpo.slice(0, maxChars) };
  cache.set(key, out);
  return out;
}

export function skillStats() {
  return db.prepare("SELECT divisao, count(*) AS n FROM skills GROUP BY divisao ORDER BY n DESC").all();
}
export function listSkills() {
  return db.prepare("SELECT id, nome, divisao, descricao FROM skills ORDER BY divisao, nome").all();
}
export { TEMAS };
