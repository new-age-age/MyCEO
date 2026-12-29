// Service worker do Jay's Co.: notificações push e cache só da interface (nunca da API)
const CACHE = "jays-ui-v8";
const UI = ["/", "/index.html", "/style.css?v=4", "/gestor.css?v=1", "/app.js?v=6", "/voice.js?v=6", "/painel.js?v=3", "/mic-worklet.js?v=1", "/icons/icon-192.png"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(UI).catch(() => {}))); });
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.pathname.startsWith("/api/") || u.pathname.startsWith("/ws/")) return;
  // rede primeiro (sempre a versão mais nova); cache só se o PC estiver fora do ar
  e.respondWith(fetch(e.request).then(r => { if (r.ok && UI.includes(u.pathname + u.search)) { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request)));
});
self.addEventListener("push", e => {
  let d = {}; try { d = e.data.json(); } catch { d = { titulo: "Jay's Co.", texto: e.data?.text() || "" }; }
  e.waitUntil(self.registration.showNotification(d.titulo || "Jay's Co.", { body: d.texto || "", icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", tag: d.tipo === "autorizacao" ? "autorizacao" : undefined, data: { url: d.url || "/" } }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(ws => { for (const w of ws) { if ("focus" in w) { w.navigate(url).catch(() => {}); return w.focus(); } } return self.clients.openWindow(url); }));
});
