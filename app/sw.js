// Garde l'appli en cache pour qu'elle s'ouvre même sans réseau.
const CACHE = "bkool-perso-v6";
const FILES = ["./", "index.html", "style.css", "manifest.webmanifest", "icon.svg",
  "js/app.js", "js/ble.js", "js/plans.js", "js/protocol.js", "js/tcx.js", "js/calc.js", "js/pip.js", "js/sync.js", "js/charts.js", "js/auto.js"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))));
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
// Réseau d'abord (pour recevoir les mises à jour), cache si pas de réseau.
self.addEventListener("fetch", (e) => {
  // Jamais les échanges avec GitHub : seulement les fichiers de l'appli
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request)));
});
