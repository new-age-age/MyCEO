// Progresso verificável do executor, independente da frequência de chamadas de ferramentas.
import { execFile } from "child_process";
import { createHash } from "crypto";
import { promisify } from "util";

const executar = promisify(execFile);
const RX_LONGA = /npm (ci|install|test)|node scripts\/teste|pip install|build|baixando|download|verificar-integridade/i;
const RX_LIMITE = /usage limit|rate.?limit|limit (reached|exceeded)|quota|too many requests|\b429\b|hit your (usage )?limit|limite de uso|credit balance|overloaded/i;

export async function impressaoDigital(dir) {
  if (!dir) return "";
  try {
    const opcoes = { cwd: dir, timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
    const [status, diff] = await Promise.all([
      executar("git", ["status", "--porcelain"], opcoes),
      executar("git", ["diff", "--stat"], opcoes),
    ]);
    return createHash("sha1").update(status.stdout).update("\0").update(diff.stdout).digest("hex");
  } catch {
    // Sem repositório (ou Git indisponível): checkpoints continuam sendo evidência válida.
    return "";
  }
}

// Apenas as últimas 30 linhas são usadas; nenhuma chamada a modelo é necessária.
export function inferirCausa(eventos = [], executor = "") {
  const linhas = eventos.flatMap(e => String(typeof e === "string" ? e : e?.texto || "").split(/\r?\n/)).slice(-30);
  const texto = linhas.join("\n");
  if (RX_LIMITE.test(texto)) return executor === "codex" ? "limite do Codex (cota/429)" : "limite do modelo (cota/429)";
  if (/aguardando (entrada|resposta|confirmacao|confirmação|autorizacao|autorização)|waiting for (input|approval)|input required|press (enter|any key)|pressione (enter|qualquer tecla)/i.test(texto)) return "aguardando entrada";

  const erros = new Map();
  const leituras = new Map();
  for (const linha of linhas) {
    // Ignora prefixos de horário, mas preserva códigos e mensagens para distinguir falhas.
    const normal = linha.replace(/^\s*(?:\[?\d{4}-\d\d-\d\d[^\s]*\]?\s*)?/, "").trim().toLowerCase();
    if (/\berro\b|\berror\b|\bfailed\b|\bfalhou\b|exception/i.test(linha)) erros.set(normal, (erros.get(normal) || 0) + 1);
    if (/\bread\b|\bcat\b|get-content|\bsed\b|\bleitura\b|\blendo\b/i.test(linha)) {
      const arquivos = linha.match(/[\w@./\\:-]+\.(?:[cm]?[jt]sx?|json|md|py|ps1|html|css|ya?ml|toml|txt)\b/gi) || [normal];
      for (const arquivo of new Set(arquivos)) {
        const chave = arquivo.replace(/\\/g, "/").toLowerCase();
        leituras.set(chave, (leituras.get(chave) || 0) + 1);
      }
    }
  }
  if ([...erros.values()].some(n => n >= 2)) return "erro repetido";
  if ([...leituras.values()].some(n => n >= 2)) return "leitura repetida dos mesmos arquivos";
  return "atividade sem alteração verificável ou checkpoint novo";
}

function minutosConfigurados(valor, padrao) {
  return Number.isFinite(Number(valor)) && Number(valor) >= 0 ? Number(valor) : padrao;
}

/**
 * Função pura. deps fornece o estado persistido, observações e limites em minutos.
 * checkpointSaida é o timestamp do último CHECKPOINT: emitido pelo executor.
 * Retorna o próximo estado para persistir. 'ok' com houveProgresso=false significa
 * que o prazo ainda não venceu; apenas progresso real renova ultimo_real.
 */
export function avaliarProgresso(t, agora, deps = {}) {
  const anterior = deps.estado;
  const quantidade = Number(deps.checkpoints) || 0;
  const digital = deps.digital || anterior?.digital || "";
  const estado = {
    task: t.id,
    digital,
    checkpoints: quantidade,
    ultimo_real: anterior?.ultimo_real ?? (t.iniciado || agora),
    diagnosticado: anterior?.diagnosticado || 0,
    verificado: agora,
  };
  const houveProgresso = Boolean(anterior && (
    (deps.digital && deps.digital !== anterior.digital) ||
    quantidade > anterior.checkpoints ||
    Number(deps.checkpointSaida || 0) > Number(anterior.verificado || 0)
  ));
  if (houveProgresso) {
    estado.ultimo_real = agora;
    estado.diagnosticado = 0;
  }
  const minutos = Math.max(0, (agora - estado.ultimo_real) / 60000);
  const causa = inferirCausa(deps.eventos || [], t.executor);
  const resultado = { acao: "ok", estado, houveProgresso, minutos, causa };
  if (houveProgresso) return resultado;

  const legitima = Boolean(deps.processoVivo && RX_LONGA.test(String(deps.ultimoEvento ?? t.progresso ?? "")));
  if (legitima && minutos < 30) return { ...resultado, acao: "legitimo" };
  if (minutos >= minutosConfigurados(deps.trocaMin, 15)) return { ...resultado, acao: "trocar" };
  if (!estado.diagnosticado && minutos >= minutosConfigurados(deps.diagMin, 10)) {
    estado.diagnosticado = 1;
    return { ...resultado, acao: "diagnosticar" };
  }
  return resultado;
}
