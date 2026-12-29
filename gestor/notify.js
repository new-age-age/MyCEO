// ============================================================
// Gestor — notificações
// - Web Push padrão (VAPID): funciona no Chrome/Android e no iPhone com o app
//   adicionado à Tela de Início (iOS 16.4+). Gratuito, sem conta de desenvolvedor.
// - Registro interno (aparece no app) + supressão de repetidas (10 min)
// ============================================================
import { createRequire } from "module";
const webpush = createRequire(import.meta.url)("web-push");
import { db, now, getSetting, setSetting } from "./db.js";
import { bus } from "./permissions.js";

let vapid = getSetting("vapid");
if (!vapid) { vapid = webpush.generateVAPIDKeys(); setSetting("vapid", vapid); }
webpush.setVapidDetails("mailto:gestor@jays.local", vapid.publicKey, vapid.privateKey);
export const vapidPublicKey = vapid.publicKey;

export function subscribe(sub, device = "") {
  if (!sub?.endpoint) throw new Error("inscrição inválida");
  db.prepare("INSERT INTO push_subs(endpoint,device,dados,criado) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET dados=excluded.dados, device=excluded.device")
    .run(sub.endpoint, device, JSON.stringify(sub), now());
}
export function unsubscribe(endpoint) { db.prepare("DELETE FROM push_subs WHERE endpoint=?").run(endpoint); }

// tipo: info | sucesso | erro | autorizacao | atencao
// prioridade baixa → só registra no app (sem push)
export async function notify(titulo, texto, { tipo = "info", chave = "", push = true, url = "/" } = {}) {
  const k = chave || (titulo + "|" + texto).slice(0, 200);
  const rec = db.prepare("SELECT id FROM notifications WHERE chave=? AND criado>?").get(k, now() - 10 * 60e3);
  if (rec) return { suprimida: true };
  db.prepare("INSERT INTO notifications(titulo,texto,tipo,chave,criado) VALUES(?,?,?,?,?)").run(titulo, texto, tipo, k, now());
  bus.emit("notification", { titulo, texto, tipo, chave: k });
  if (!push) return { ok: true, push: 0 };
  const subs = db.prepare("SELECT s.* FROM push_subs s LEFT JOIN devices d ON d.id=s.device WHERE s.device='' OR s.device='local' OR d.revogado=0").all();
  let enviados = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification(JSON.parse(s.dados), JSON.stringify({ titulo, texto, tipo, url }), { TTL: 3600 * 12 });
      enviados++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) unsubscribe(s.endpoint); // inscrição vencida
    }
  }));
  return { ok: true, push: enviados };
}

export function listNotifications(limite = 50) {
  return db.prepare("SELECT * FROM notifications ORDER BY id DESC LIMIT ?").all(limite);
}
export function markRead() { db.prepare("UPDATE notifications SET lida=1 WHERE lida=0").run(); }
