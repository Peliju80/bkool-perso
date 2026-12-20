// Calculs purs : calories, équivalent en pas, moyenne récente, réparation d'une ancienne sortie.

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
 * Secondes manquantes d'une sortie enregistrée avant la correction du chrono (v absent).
 * 0 si la sortie est récente ou si l'écart est négligeable.
 */
export function missingSeconds(entry) {
  if (entry.v || !entry.start || !entry.date) return 0;
  const real = Math.round((new Date(entry.date) - new Date(entry.start)) / 1000);
  return real - entry.sec > 60 ? real - entry.sec : 0;
}

/** Recalcule une ancienne sortie sur sa durée réelle, en comblant les trous de la trace. */
export function repairEntry(entry, track) {
  const real = entry.sec + missingSeconds(entry);
  const out = [];
  let dist = 0;
  let joules = 0;
  const fallback = { watts: entry.avgW, cadence: entry.avgC, speed: (entry.km * 1000) / Math.max(1, entry.sec) };
  const push = (t, w, c, v) => {
    dist += v;
    joules += w;
    out.push([t, Math.round(w), Math.round(c), Math.round(dist), Math.round(v * 100) / 100, 0]);
  };
  const pts = track ?? [];
  let t = 0;
  for (let i = 0; i <= pts.length; i++) {
    const at = i < pts.length ? Math.min(pts[i][0], real) : real;
    if (t < at) {
      const m = meanPoints([...pts.slice(Math.max(0, i - 30), i), ...pts.slice(i, i + 30)]) ?? fallback;
      for (; t < at; t++) push(t, m.watts, m.cadence, m.speed);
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
