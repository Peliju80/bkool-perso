// Calculs purs : calories, équivalent en pas, moyenne récente, réparation d'une ancienne séance, progression.

// Rendement du corps à vélo ≈ 24 % : 1 kJ mesuré aux pédales ≈ 1 kcal dépensée.
const EFFICIENCY = 0.24;
export const kcalFromKj = (kj) => kj / 4.184 / EFFICIENCY;

// Marche normale : pas = 41,4 % de la taille, 4,8 km/h, 3,5 MET (kcal par kg et par heure).
export function walkKcal(steps, weightKg, heightCm) {
  const km = (steps * 0.414 * heightCm) / 100 / 1000;
  return (km / 4.8) * 3.5 * weightKg;
}
export const stepsFromKcal = (kcal, weightKg, heightCm) => (kcal / walkKcal(10000, weightKg, heightCm)) * 10000;

/** Moyenne watts / cadence de quelques points [t, watts, cadence, distance, vitesse, fc]. */
export function meanPoints(pts) {
  if (!pts.length) return null;
  const avg = (i) => pts.reduce((a, p) => a + (p[i] || 0), 0) / pts.length;
  return { watts: avg(1), cadence: Math.round(avg(2)), speed: avg(4) };
}

/**
 * Secondes manquantes d'une séance enregistrée avant la correction du chrono (v absent).
 * 0 si la séance est récente ou si l'écart est négligeable.
 */
export function missingSeconds(entry) {
  if (entry.v || !entry.start || !entry.date) return 0;
  const real = Math.round((new Date(entry.date) - new Date(entry.start)) / 1000);
  return real - entry.sec > 60 ? real - entry.sec : 0;
}

/** Recalcule une ancienne séance sur sa durée réelle, en comblant les trous de la trace. */
export function repairEntry(entry, track) {
  const real = entry.sec + missingSeconds(entry);
  const out = [];
  let dist = 0;
  let joules = 0;
  const fallback = { watts: entry.avgW, cadence: entry.avgC, speed: (entry.km * 1000) / Math.max(1, entry.sec) };
  const push = (t, w, c, v, est) => {
    dist += v;
    joules += w;
    out.push([t, Math.round(w), Math.round(c), Math.round(dist), Math.round(v * 100) / 100, 0, ...(est ? [1] : [])]);
  };
  const pts = track ?? [];
  let t = 0;
  for (let i = 0; i <= pts.length; i++) {
    const at = i < pts.length ? Math.min(pts[i][0], real) : real;
    if (t < at) {
      const m = meanPoints([...pts.slice(Math.max(0, i - 30), i), ...pts.slice(i, i + 30)]) ?? fallback;
      for (; t < at; t++) push(t, m.watts, m.cadence, m.speed, true);
    }
    if (i < pts.length && t === at && t < real) { push(t, pts[i][1], pts[i][2], pts[i][4]); t++; }
  }
  return {
    entry: {
      ...entry, v: 2, sec: real, estSec: real - entry.sec, km: dist / 1000,
      avgW: Math.round(joules / Math.max(1, real)), kj: Math.round(joules / 1000),
    },
    track: out,
  };
}

/**
 * Meilleure puissance moyenne tenue pendant `sec` secondes d'affilée, ou null.
 * Les trous (pauses) comptent 0 W ; un passage estimé (7e valeur du point = 1) à plus de 10 % ne compte pas.
 */
export function bestPower(track, sec = 1200) {
  if (!track?.length) return null;
  const n = track.at(-1)[0] + 1;
  if (n < sec) return null;
  const watts = new Float64Array(n);
  const est = new Uint8Array(n);
  track.forEach((p, i) => {
    const next = track[i + 1]?.[0] ?? p[0] + 1;
    const end = next - p[0] <= 5 ? next : p[0] + 1;
    for (let t = p[0]; t < end; t++) { watts[t] = p[1]; est[t] = p[6] ? 1 : 0; }
  });
  let sum = 0, e = 0, best = 0;
  for (let t = 0; t < n; t++) {
    sum += watts[t]; e += est[t];
    if (t >= sec) { sum -= watts[t - sec]; e -= est[t - sec]; }
    if (t >= sec - 1 && e <= sec * 0.1) best = Math.max(best, sum / sec);
  }
  return best > 0 ? Math.round(best) : null;
}

/** Record 20 min d'une séance ; null si une partie a été estimée sans être repérée dans la trace. */
export const best20Of = (entry, track) =>
  entry.estSec > 60 && !track?.some((p) => p[6]) ? null : bestPower(track);

const DAY = 864e5;
/** Meilleure puissance 20 min des 4 dernières semaines, comparée à tout ce qui précède. */
export function progress(entries, now = Date.now()) {
  const max = (l) => (l.length ? Math.max(...l.map((x) => x.best20)) : null);
  const ok = entries.filter((x) => !x.demo && x.best20);
  const age = (x) => now - new Date(x.date);
  const recent = max(ok.filter((x) => age(x) <= 28 * DAY));
  const before = max(ok.filter((x) => age(x) > 28 * DAY));
  return { recent, before, pct: recent && before ? Math.round((recent / before - 1) * 100) : null };
}

/** Les `n` dernières semaines (du lundi au dimanche) : [{ start, sec, kj, count }], la plus ancienne d'abord. */
export function weekly(entries, n = 12, now = Date.now()) {
  const monday = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };
  const out = Array.from({ length: n }, (_, i) => {
    const d = monday(now);
    d.setDate(d.getDate() - 7 * (n - 1 - i));
    return { start: d, sec: 0, kj: 0, count: 0 };
  });
  for (const x of entries) {
    if (x.demo) continue;
    const w = out.find((o) => +o.start === +monday(x.start ?? x.date));
    if (w) { w.sec += x.sec; w.kj += x.kj; w.count++; }
  }
  return out;
}

/** Watts par tr/min attendus à un niveau, d'après les mesures { niveau: { k, n } } (interpolés entre deux niveaux connus). */
export function levelFactor(learned, level) {
  const known = Object.keys(learned).map(Number).filter((l) => learned[l].n >= 10).sort((a, b) => a - b);
  if (known.includes(level)) return learned[level].k;
  const lo = known.filter((l) => l < level).at(-1);
  const hi = known.find((l) => l > level);
  if (lo == null || hi == null) return null;
  return learned[lo].k + ((learned[hi].k - learned[lo].k) * (level - lo)) / (hi - lo);
}
