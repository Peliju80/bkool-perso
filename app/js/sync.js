// Synchronisation téléphone ↔ PC par un dépôt GitHub PRIVÉ (API « contents »).
// seances/<id>.json = { entry, track } ; profil.json = { updated, poids, taille, seuil, séances et parcours perso }.
export const REPO = "Peliju80/bkool-seances";
const API = `https://api.github.com/repos/${REPO}`;

const toB64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
};
const fromB64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

/**
 * local = { entries(), upsert(entry), remove(id), track(id), profile(), setProfile(p, first) → fusion à renvoyer ? }
 * store = { get(k, défaut), set(k, v) } ; onStatus({ state: off|busy|ok|offline|error, msg })
 */
export function createSync({ local, store, onStatus, fetchFn = (...a) => fetch(...a) }) {
  // shas : version connue de chaque séance ; dirty : modifiée ici ; deleted : à supprimer en ligne
  const state = Object.assign({ shas: {}, dirty: {}, deleted: {}, profil: null, at: 0 }, store.get("sync", {}));
  const save = () => store.set("sync", state);
  let running = null;
  let again = false;
  const token = () => store.get("ghToken", "");

  async function api(path, { method = "GET", body, raw = false, ok404 = false } = {}) {
    const r = await fetchFn(API + path, {
      method,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token()}`,
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (r.ok) return r.status === 204 ? null : r.json();
    if (r.status === 404 && ok404) return null;
    const msg = {
      401: "Clé GitHub refusée ou expirée : crée-en une nouvelle.",
      403: "GitHub refuse l'accès : la clé doit avoir « Contents : Read and write ».",
      404: "Dépôt introuvable : la clé doit être limitée au dépôt bkool-seances.",
    }[r.status] ?? `Erreur GitHub ${r.status}`;
    throw Object.assign(new Error(msg), { status: r.status });
  }
  const put = (path, data, sha, message) =>
    api(`/contents/${path}`, { method: "PUT", body: { message, content: toB64(JSON.stringify(data)), ...(sha ? { sha } : {}) } });

  async function listRemote() {
    const files = await api("/contents/seances", { ok404: true });
    if (!files) return null;
    return Object.fromEntries(files.filter((f) => f.name.endsWith(".json")).map((f) => [f.name.slice(0, -5), f.sha]));
  }

  async function pass() {
    let remote = await listRemote();
    // Dossier absent : on ne supprime jamais rien ici, on renvoie tout.
    if (!remote) { remote = {}; state.shas = {}; }

    for (const id of Object.keys(state.deleted)) {
      if (remote[id]) {
        await api(`/contents/seances/${id}.json`, { method: "DELETE", body: { message: `Suppression ${id}`, sha: remote[id] } });
        delete remote[id];
      }
      delete state.deleted[id]; delete state.shas[id]; delete state.dirty[id];
      save();
    }

    for (const entry of local.entries()) {
      const { id } = entry;
      if (entry.demo) continue;
      if (!remote[id] && state.shas[id] && !state.dirty[id]) { // supprimée depuis l'autre appareil
        local.remove(id);
        delete state.shas[id];
        save();
        continue;
      }
      if (remote[id] && !state.dirty[id]) continue;
      const mark = state.dirty[id];
      // La trace n'est plus sur cet appareil : on reprend celle du dépôt pour ne pas l'effacer.
      const track = local.track(id) ?? (remote[id] ? (await api(`/contents/seances/${id}.json`, { raw: true })).track : null);
      const r = await put(`seances/${id}.json`, { entry, track }, remote[id], `Séance du ${entry.start?.slice(0, 10) ?? id}`);
      state.shas[id] = remote[id] = r.content.sha;
      if (state.dirty[id] === mark) delete state.dirty[id];
      save();
    }

    for (const [id, sha] of Object.entries(remote)) {
      if (state.shas[id] === sha || state.dirty[id] || state.deleted[id]) continue;
      const data = await api(`/contents/seances/${id}.json`, { raw: true });
      if (state.deleted[id]) continue;
      local.upsert(data.entry);
      state.shas[id] = sha;
      save();
    }

    const file = await api("/contents/profil.json", { ok404: true });
    const theirs = file ? JSON.parse(fromB64(file.content)) : null;
    if (theirs && (state.profil === null || theirs.updated > local.profile().updated)) {
      local.setProfile(theirs, state.profil === null);
    }
    const mine = local.profile();
    if (mine.updated && (!theirs || mine.updated > theirs.updated)) await put("profil.json", mine, file?.sha, "Réglages");
    state.profil = mine.updated;
  }

  async function run() {
    onStatus({ state: "busy", msg: "Synchronisation…" });
    try {
      for (let tries = 0; ; tries++) {
        again = false;
        try { await pass(); }
        catch (e) {
          // L'autre appareil a écrit en même temps : on relit et on recommence.
          if ((e.status === 409 || e.status === 422) && tries < 3) continue;
          throw e;
        }
        if (!again) break;
      }
      state.at = Date.now();
      save();
      onStatus({ state: "ok", msg: "" });
      return true;
    } catch (e) {
      save();
      onStatus(e.status ? { state: "error", msg: e.message } : { state: "offline", msg: "Pas de réseau : envoi au prochain passage." });
      return false;
    }
  }

  return {
    connected: () => !!token(),
    lastSync: () => state.at,
    pending: () => local.entries().filter((e) => !e.demo && (!state.shas[e.id] || state.dirty[e.id])).length,
    isSynced: (id) => !!state.shas[id] && !state.dirty[id],
    touch(id) { state.dirty[id] = Date.now() + Math.random(); save(); },
    forget(id) {
      if (state.shas[id]) state.deleted[id] = 1;
      delete state.dirty[id];
      save();
    },
    sync() {
      if (!token()) { onStatus({ state: "off", msg: "" }); return Promise.resolve(false); }
      if (running) { again = true; return running; }
      running = run().finally(() => (running = null));
      return running;
    },
    async connect(newToken) {
      const old = token();
      store.set("ghToken", newToken.trim());
      try {
        const repo = await api("");
        if (!repo.private) throw new Error("Ce dépôt est public : synchronisation refusée.");
      } catch (e) { store.set("ghToken", old); throw e; }
      return this.sync();
    },
    disconnect() { store.set("ghToken", ""); onStatus({ state: "off", msg: "" }); },
    async remoteTrack(id) {
      if (!token() || !state.shas[id]) return null;
      return (await api(`/contents/seances/${id}.json`, { raw: true })).track;
    },
  };
}
