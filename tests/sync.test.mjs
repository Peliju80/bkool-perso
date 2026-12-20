// Synchronisation entre deux appareils, avec un faux GitHub en mémoire.
import assert from "node:assert/strict";
import { createSync } from "../app/js/sync.js";
import { bestPower, best20Of, progress, weekly, levelFactor, repairEntry } from "../app/js/calc.js";
import { PRESET_WORKOUTS, scaleWorkout, TEST_ID } from "../app/js/plans.js";

export function fakeGitHub({ isPrivate = true } = {}) {
  const files = {}; // chemin → { sha, content (base64) }
  let n = 0;
  const hub = {
    files, calls: [], down: false, beforePut: null,
    async fetch(url, { method = "GET", headers = {}, body } = {}) {
      if (hub.down) throw new TypeError("Failed to fetch");
      const path = new URL(url).pathname.replace("/repos/Peliju80/bkool-seances", "").replace(/^\/contents\//, "");
      hub.calls.push(method + " " + path);
      const res = (status, json) => ({ ok: status < 300, status, json: async () => json });
      if (headers.Authorization !== "Bearer bonne-cle") return res(401);
      if (path === "") return res(200, { private: isPrivate });
      const f = files[path];
      if (method === "GET") {
        if (f) return res(200, headers.Accept.includes("raw") ? JSON.parse(Buffer.from(f.content, "base64").toString("utf8")) : { ...f });
        const dir = Object.keys(files).filter((p) => p.startsWith(path + "/"));
        return dir.length ? res(200, dir.map((p) => ({ name: p.split("/").pop(), sha: files[p].sha }))) : res(404);
      }
      const b = JSON.parse(body);
      if (method === "PUT") { await hub.beforePut?.(path); }
      const cur = files[path];
      if (cur && !b.sha) return res(422);
      if ((cur?.sha ?? undefined) !== b.sha) return res(409);
      if (method === "DELETE") { delete files[path]; return res(200, {}); }
      files[path] = { sha: "v" + ++n, content: b.content };
      return res(201, { content: { sha: files[path].sha } });
    },
  };
  return hub;
}

function device(hub, entries = [], profile = { updated: 0, weight: 75 }) {
  const mem = { ghToken: "bonne-cle" };
  const d = { list: entries, tracks: Object.fromEntries(entries.map((e) => [e.id, [[0, 100, 80, 0, 5, 0]]])), profil: profile, status: [] };
  d.sync = createSync({
    store: { get: (k, def) => (k in mem ? JSON.parse(JSON.stringify(mem[k])) : def), set: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); } },
    fetchFn: hub.fetch,
    onStatus: (s) => d.status.push(s),
    local: {
      entries: () => d.list,
      upsert: (e) => { d.list = [e, ...d.list.filter((x) => x.id !== e.id)]; },
      remove: (id) => { d.list = d.list.filter((x) => x.id !== id); },
      track: (id) => d.tracks[id] ?? null,
      profile: () => d.profil,
      setProfile: (p) => { d.profil = p; },
    },
  });
  d.mem = mem;
  d.ids = () => d.list.map((x) => x.id).sort().join();
  return d;
}
const E = (id, more = {}) => ({ id, start: "2026-12-19T18:00:00Z", name: "Séance home trainer Bkool — été", sec: 60, ...more });

const hub = fakeGitHub();
const tel = device(hub, [E("s1"), E("s2"), E("demo", { demo: true })], { updated: 5, weight: 82 });
const pc = device(hub);
await Promise.all([tel.sync.sync()]);
assert.equal(tel.sync.pending(), 0);
assert.ok(!hub.files["seances/demo.json"], "la démo ne part pas");
await pc.sync.sync();
assert.equal(pc.ids(), "s1,s2");
assert.equal(pc.list[0].name, "Séance home trainer Bkool — été", "accents intacts");
assert.equal(pc.profil.weight, 82);
assert.equal((await pc.sync.remoteTrack("s1")).length, 1);
assert.equal(await tel.sync.sync(), true);
hub.calls.length = 0; await tel.sync.sync();
assert.deepEqual(hub.calls, ["GET seances", "GET profil.json"], "rien à faire = 2 lectures");

// Modification sur le PC (sans la trace en local) : elle revient au téléphone et la trace reste en ligne
pc.list = pc.list.map((x) => (x.id === "s1" ? { ...x, strava: "oui" } : x)); pc.sync.touch("s1");
await pc.sync.sync(); await tel.sync.sync();
assert.equal(tel.list.find((x) => x.id === "s1").strava, "oui");
assert.equal((await pc.sync.remoteTrack("s1")).length, 1, "trace conservée");

// Hors ligne, puis retour du réseau
hub.down = true; tel.list = [E("s3"), ...tel.list]; tel.tracks.s3 = [[0, 1, 1, 0, 0, 0]];
assert.equal(await tel.sync.sync(), false);
assert.equal(tel.status.at(-1).state, "offline"); assert.equal(tel.sync.pending(), 1);
hub.down = false; await tel.sync.sync(); await pc.sync.sync();
assert.equal(pc.ids(), "s1,s2,s3");

// Suppression sur le PC → disparaît du téléphone ; et ne revient pas
pc.sync.forget("s2"); pc.list = pc.list.filter((x) => x.id !== "s2");
await pc.sync.sync(); await tel.sync.sync(); await pc.sync.sync();
assert.equal(pc.ids(), "s1,s3"); assert.ok(!tel.ids().includes("s2"));

// Conflit : l'autre appareil écrit pendant l'envoi
let once = true;
hub.beforePut = async (p) => { if (once && p === "seances/s3.json") { once = false; hub.files[p].sha = "autre"; } };
pc.sync.touch("s3"); assert.equal(await pc.sync.sync(), true); hub.beforePut = null;

// Dépôt vidé : on ne perd rien, tout est renvoyé
for (const k of Object.keys(hub.files)) delete hub.files[k];
await tel.sync.sync();
assert.ok(tel.ids().includes("s1") && tel.ids().includes("s3") && hub.files["seances/s1.json"]);

// Clé refusée, dépôt public
const bad = device(hub, [E("x")]); bad.mem.ghToken = "";
await assert.rejects(bad.sync.connect("mauvaise"), /refusée/); assert.equal(bad.sync.connected(), false);
const pub = device(fakeGitHub({ isPrivate: false }), [E("x")]); pub.mem.ghToken = "";
await assert.rejects(pub.sync.connect("bonne-cle"), /public/);
console.log("OK : synchronisation");

// --- Progression
const flat = (n, w, est) => Array.from({ length: n }, (_, i) => [i, w, 85, i * 8, 8, 0, ...(est ? [1] : [])]);
assert.equal(bestPower(flat(1199, 150)), null);
assert.equal(bestPower(flat(1200, 150)), 150);
assert.equal(bestPower([...flat(600, 100), ...flat(1200, 180).map((p) => [p[0] + 600, ...p.slice(1)])]), 180);
assert.equal(bestPower(flat(1800, 150, true)), null, "passage estimé ignoré");
assert.equal(best20Of({ estSec: 300 }, flat(1800, 150)), null);
const broken = flat(1200, 200).map((p) => [p[0] < 600 ? p[0] : p[0] + 600, ...p.slice(1)]);
assert.equal(bestPower(broken), 100, "une pause compte 0 W");
const now = Date.parse("2026-12-20T12:00:00"); // dimanche
const day = (n) => new Date(now - n * 864e5).toISOString();
const list = [{ date: day(2), best20: 168, sec: 1800, kj: 250 }, { date: day(40), best20: 150, sec: 1800, kj: 200 }, { date: day(1), best20: 400, sec: 9, kj: 9, demo: true }];
assert.deepEqual(progress(list, now), { recent: 168, before: 150, pct: 12 });
const w = weekly(list, 12, now);
assert.equal(w.length, 12); assert.equal(w.at(-1).sec, 1800); assert.equal(w.reduce((a, x) => a + x.count, 0), 2);
assert.equal(w.at(-1).start.getDay(), 1);
assert.equal(levelFactor({ 4: { k: 1, n: 50 }, 8: { k: 3, n: 50 }, 10: { k: 9, n: 2 } }, 6), 2);
assert.equal(levelFactor({ 4: { k: 1, n: 50 } }, 9), null);
const end = PRESET_WORKOUTS.find((x) => x.id === "endurance");
assert.deepEqual(scaleWorkout(end, 210).steps, end.steps);
assert.equal(scaleWorkout(end, 168).steps[2].value, 120);
const test = PRESET_WORKOUTS.find((x) => x.id === TEST_ID);
assert.deepEqual(scaleWorkout(test, 168).steps, test.steps);
const rep = repairEntry({ id: "a", start: day(1), date: new Date(Date.parse(day(1)) + 1800e3).toISOString(), sec: 600, km: 5, avgW: 150, avgC: 85, kj: 90 }, flat(600, 150));
assert.equal(best20Of(rep.entry, rep.track), null, "durée réparée : pas de faux record");
console.log("OK : progression");
