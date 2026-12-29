// ============================================================
// Gestor — modelos gratuitos disponíveis (OmniRoute, rota local)
// Lista de modelos do combo "gratis" + troca circular de modelo.
// Sem serviço pago: apenas http://127.0.0.1:20128.
// ============================================================
import { audit } from './db.js';

const CACHE_MS = 5 * 60 * 1000;          // cache de 5 minutos
const BASE_URL = process.env.GESTOR_OMNIROUTE_URL || "http://127.0.0.1:20128";

// Modelos que o Claude Code aceita: o alias "gratis" (combo do OmniRoute)
// e os modelos concretos "provedor/modelo" listados no combo.
export const MODELO_PADRAO = "gratis";

let cache = { modelos: null, timestamp: 0 };

// Limpa o cache (testes e troca de configuração).
export function resetarCacheModelos() { cache = { modelos: null, timestamp: 0 }; }

// Lista de modelos gratuitos.
// Prioridade: GESTOR_MODELOS_GRATIS (separado por vírgulas) > combo "gratis" do OmniRoute.
// Se a consulta falhar: ["gratis"] (alias do combo, sempre disponível).
export async function modelosGratis({ fetchImpl = globalThis.fetch, baseUrl = BASE_URL } = {}) {
  const agora = Date.now();
  if (cache.modelos && (agora - cache.timestamp < CACHE_MS)) return cache.modelos;

  const configurado = String(process.env.GESTOR_MODELOS_GRATIS || "").trim();
  if (configurado) {
    const lista = configurado.split(",").map(m => m.trim()).filter(Boolean);
    cache = { modelos: lista.length ? lista : [MODELO_PADRAO], timestamp: agora };
    return cache.modelos;
  }

  try {
    const resp = await fetchImpl(baseUrl + "/api/v1/combos", { signal: AbortSignal.timeout(5000) });
    if (!resp || !resp.ok) throw new Error(`HTTP ${resp?.status ?? "sem resposta"}`);
    const dados = await resp.json();
    const combo = (dados?.data || []).find(c => c.name === "gratis");
    if (!combo) throw new Error("combo 'gratis' não encontrado no OmniRoute");
    const lista = [MODELO_PADRAO, ...(combo.models || []).map(m => m.model).filter(Boolean)];
    cache = { modelos: lista, timestamp: agora };
    return lista;
  } catch (e) {
    try { audit("gestor", "erro_lista_modelos", String(e.message).slice(0, 300)); } catch {}
    return [MODELO_PADRAO];
  }
}

// Próximo modelo da lista, circular: sempre diferente do atual (quando há mais de um).
export function proximoModelo(atual, lista) {
  const l = Array.isArray(lista) ? lista.filter(Boolean) : [];
  if (!l.length) return atual || MODELO_PADRAO;
  if (l.length === 1) return l[0];
  const i = l.indexOf(atual);
  return l[(i === -1 ? 0 : (i + 1) % l.length)];
}
