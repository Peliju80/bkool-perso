// Séances (courbes de puissance dans le temps) et parcours (pentes sur la distance).

const m = (min, mode, value) => ({ sec: Math.round(min * 60), mode, value });

function repeat(n, blocks) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(...blocks.map((b) => ({ ...b })));
  return out;
}

export const TEST_ID = "test20";
export const PRESET_WORKOUTS = [
  {
    id: "decouverte",
    name: "Découverte — 20 min",
    steps: [m(5, "erg", 100), m(10, "erg", 140), m(5, "erg", 100)],
  },
  {
    id: "endurance",
    name: "Endurance — 45 min",
    steps: [m(5, "erg", 100), m(5, "erg", 125), m(30, "erg", 150), m(5, "erg", 100)],
  },
  {
    id: "pyramide",
    name: "Pyramide — 26 min",
    steps: [
      m(5, "erg", 100), m(2, "erg", 140), m(2, "erg", 170), m(2, "erg", 200), m(2, "erg", 230),
      m(2, "erg", 200), m(2, "erg", 170), m(2, "erg", 140), m(7, "erg", 100),
    ],
  },
  {
    id: "3030",
    name: "Intervalles 30/30 ×10 — 25 min",
    steps: [m(8, "erg", 110), ...repeat(10, [m(0.5, "erg", 230), m(0.5, "erg", 100)]), m(7, "erg", 100)],
  },
  {
    id: "seuil",
    name: "Seuil 3 × 8 min — 45 min",
    steps: [
      m(10, "erg", 110),
      ...repeat(3, [m(8, "erg", 200), m(4, "erg", 110)]),
      m(5, "erg", 100),
    ],
  },
  {
    id: "niveaux",
    name: "Escalier de niveaux — 27 min",
    steps: [3, 5, 7, 9, 11, 9, 7, 5, 3].map((l) => m(3, "level", l)),
  },
  {
    id: TEST_ID,
    name: "Test 20 min — 35 min",
    info: "10 min tranquille, puis 20 min le plus fort possible à allure régulière (règle avec − / +), puis 5 min de retour au calme. À la fin, les autres séances se règlent sur ton résultat.",
    steps: [m(10, "level", 3), m(20, "level", 6), m(5, "level", 2)],
  },
];

// Les séances toutes faites sont écrites pour une puissance seuil de 210 W.
const REF_FTP = 210;
/** Séance adaptée à une puissance seuil (W) ; inchangée si elle est inconnue. */
export function scaleWorkout(w, ftp) {
  if (!ftp) return w;
  return {
    ...w,
    steps: w.steps.map((s) => (s.mode === "erg" ? { ...s, value: Math.max(50, Math.round((s.value * ftp) / REF_FTP / 5) * 5) } : s)),
  };
}

const seg = (km, pct) => ({ m: Math.round(km * 1000), pct });

export const PRESET_ROUTES = [
  {
    id: "plat",
    name: "Plat roulant — 10 km",
    segs: [seg(2, 0), seg(1, 1), seg(2, 0.5), seg(1, -0.5), seg(2, 1.5), seg(2, 0)],
  },
  {
    id: "vallonne",
    name: "Vallonné — 15 km",
    segs: [
      seg(1.5, 1), seg(1, 4), seg(0.8, 6), seg(1, -3), seg(1.5, 0.5), seg(1.2, 5), seg(0.6, 8),
      seg(1.4, -4), seg(1, 2), seg(1.5, 3.5), seg(1.5, -2), seg(2, 0.5),
    ],
  },
  {
    id: "col",
    name: "Grande montée — 9 km",
    segs: [seg(1, 1.5), seg(1, 4), seg(2, 6), seg(1, 7.5), seg(1.5, 8.5), seg(1, 6), seg(1.5, 3)],
  },
  {
    id: "murs",
    name: "Les murs — 8 km",
    segs: [
      seg(1.5, 0.5), seg(0.4, 10), seg(1, 0), seg(0.5, 12), seg(1, -2), seg(0.3, 14),
      seg(1.5, 0), seg(0.5, 9), seg(1.3, -1),
    ],
  },
];

/** Parcours aléatoire : longueur en km, pente max en %. */
export function randomRoute(km = 12, maxPct = 8) {
  const segs = [];
  let total = 0;
  let pct = 0;
  while (total < km * 1000) {
    const len = 300 + Math.round(Math.random() * 9) * 100;
    pct = Math.max(-maxPct / 2, Math.min(maxPct, pct + (Math.random() - 0.45) * maxPct * 0.6));
    pct = Math.round(pct * 2) / 2;
    segs.push({ m: len, pct });
    total += len;
  }
  return { id: "alea", name: `Aléatoire — ${km} km`, segs };
}

export const workoutDuration = (w) => w.steps.reduce((s, x) => s + x.sec, 0);
export const routeLength = (r) => r.segs.reduce((s, x) => s + x.m, 0);

/** Étape en cours à t secondes : { index, step, start, end } ou null si fini. */
export function stepAt(w, t) {
  let start = 0;
  for (let i = 0; i < w.steps.length; i++) {
    const end = start + w.steps[i].sec;
    if (t < end) return { index: i, step: w.steps[i], start, end };
    start = end;
  }
  return null;
}

/** Tronçon en cours à d mètres : { index, seg, start, end } ou null si fini. */
export function segAt(r, d) {
  let start = 0;
  for (let i = 0; i < r.segs.length; i++) {
    const end = start + r.segs[i].m;
    if (d < end) return { index: i, seg: r.segs[i], start, end };
    start = end;
  }
  return null;
}

/** Dénivelé positif cumulé en mètres. */
export const routeClimb = (r) =>
  Math.round(r.segs.reduce((s, x) => s + (x.pct > 0 ? (x.m * x.pct) / 100 : 0), 0));

// Vitesse estimée à partir des watts et de la pente (vélo de route, sans vent).
const G = 9.81;
const CRR = 0.004;
const CDA = 0.32;
const RHO = 1.225;

/** Vitesse d'équilibre en m/s pour une puissance (W), une pente (%) et une masse totale (kg). */
export function speedFrom(watts, pct, massKg) {
  const theta = Math.atan(pct / 100);
  const a = massKg * G * (CRR * Math.cos(theta) + Math.sin(theta));
  const b = 0.5 * RHO * CDA;
  const p = Math.max(0, watts);
  // P(v) = v·(a + b·v²) ; en descente (a < 0) elle s'annule en v0 puis croît.
  let lo = a < 0 ? Math.sqrt(-a / b) : 0;
  let hi = 40;
  if (p === 0) return lo;
  for (let i = 0; i < 50; i++) {
    const v = (lo + hi) / 2;
    if (v * (a + b * v * v) < p) lo = v;
    else hi = v;
  }
  return lo;
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const mn = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(mn)}:${pad(s)}` : `${pad(mn)}:${pad(s)}`;
}
