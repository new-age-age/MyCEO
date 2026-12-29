// ============================================================
// Autenticação por dispositivo
// - Senha do config.json só serve para AUTORIZAR um aparelho novo
// - Cada aparelho recebe um token aleatório próprio (cookie HttpOnly), revogável
// - Limite de tentativas de login por IP (proteção contra força bruta)
// ============================================================
import crypto from "crypto";
import { db, now, uid, audit } from "./db.js";
import { bus } from "./permissions.js";

const COOKIE = "jays_dev";
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const tentativas = new Map(); // ip -> [timestamps]

export function parseCookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach(c => {
    const i = c.indexOf("=");
    if (i > -1) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}
function ipOf(req) { return (req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").toString().split(",")[0].trim(); }
function seguro(req) { return req.headers["x-forwarded-proto"] === "https" || !!req.socket?.encrypted; }

export function createAuth({ senha, legacyToken }) {
  const SENHA = (senha || "").trim();

  function deviceFromToken(tok) {
    if (!tok) return null;
    const d = db.prepare("SELECT * FROM devices WHERE token_hash=? AND revogado=0").get(sha(tok));
    if (d && now() - d.visto > 60e3) db.prepare("UPDATE devices SET visto=? WHERE id=?").run(now(), d.id);
    return d || null;
  }

  function issue(req, res, nome) {
    const tok = crypto.randomBytes(32).toString("hex");
    const id = uid("d_");
    const ua = String(req.headers["user-agent"] || "").slice(0, 200);
    const apelido = nome || (/iphone/i.test(ua) ? "iPhone" : /android/i.test(ua) ? "Android" : /windows/i.test(ua) ? "PC Windows" : "Aparelho");
    db.prepare("INSERT INTO devices(id,nome,token_hash,agente,criado,visto,ip) VALUES(?,?,?,?,?,?,?)").run(id, apelido, sha(tok), ua, now(), now(), ipOf(req));
    res.setHeader("Set-Cookie", `${COOKIE}=${tok}; Path=/; Max-Age=${60 * 60 * 24 * 400}; HttpOnly; SameSite=Lax${seguro(req) ? "; Secure" : ""}`);
    audit("auth", "dispositivo_autorizado", `${apelido} ${ipOf(req)}`);
    return id;
  }

  // retorna o dispositivo autenticado (ou {id:"local"} quando sem senha)
  function authenticate(req, res) {
    if (!SENHA) return { id: "local", nome: "sem senha" };
    const c = parseCookies(req);
    const d = deviceFromToken(c[COOKIE]);
    if (d) return d;
    // cookie antigo (antes do Gestor): converte para token de dispositivo uma vez
    if (legacyToken && c.jays_auth === legacyToken && res) {
      const id = issue(req, res, "");
      return db.prepare("SELECT * FROM devices WHERE id=?").get(id);
    }
    return null;
  }

  function loginRoute(req, res) {
    if (!SENHA) return res.json({ ok: true });
    const ip = ipOf(req);
    const lista = (tentativas.get(ip) || []).filter(t => now() - t < 15 * 60e3);
    if (lista.length >= 8) return res.status(429).json({ error: "Muitas tentativas. Aguarde 15 minutos." });
    const ok = crypto.timingSafeEqual(Buffer.from(sha((req.body?.senha || "").trim()), "hex"), Buffer.from(sha(SENHA), "hex"));
    if (!ok) {
      lista.push(now()); tentativas.set(ip, lista);
      audit("auth", "login_falhou", ip);
      return res.status(401).json({ error: "Senha incorreta" });
    }
    tentativas.delete(ip);
    issue(req, res, String(req.body?.aparelho || "").slice(0, 40));
    res.json({ ok: true });
  }

  function middleware(req, res, next) {
    if (!SENHA) return next();
    const livres = ["/login.html", "/api/login", "/manifest.webmanifest", "/sw.js", "/icons/", "/.well-known/", "/style.css"];
    if (livres.some(p => req.path === p || (p.endsWith("/") && req.path.startsWith(p)))) return next();
    const d = authenticate(req, res);
    if (d) { req.device = d; return next(); }
    if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Não autorizado" });
    if (req.method === "GET" && req.accepts("html")) return res.redirect("/login.html");
    return res.status(401).json({ error: "Não autorizado" });
  }

  function logout(req, res) {
    const d = deviceFromToken(parseCookies(req)[COOKIE]);
    if (d) revokeDevice(d.id, "logout");
    res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; Max-Age=0`);
    res.json({ ok: true });
  }

  return { authenticate, loginRoute, middleware, logout };
}

export function listDevices() { return db.prepare("SELECT id,nome,agente,criado,visto,ip,revogado FROM devices ORDER BY visto DESC").all(); }
export function revokeDevice(id, quem = "usuario") { audit(quem, "dispositivo_revogado", id); const changed = db.prepare("UPDATE devices SET revogado=1 WHERE id=?").run(id).changes > 0; if (changed) { db.prepare("DELETE FROM push_subs WHERE device=?").run(id); bus.emit("device_revoked", { id }); } return changed; }
