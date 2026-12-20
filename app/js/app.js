import { orderFor, levelToSlope } from "./protocol.js";
import { bluetoothAvailable, connectBike, demoBike } from "./ble.js";
import {
  PRESET_WORKOUTS, PRESET_ROUTES, randomRoute, workoutDuration, routeLength, routeClimb,
  stepAt, segAt, speedFrom, fmtTime,
} from "./plans.js";
import { buildTcx, tcxName } from "./tcx.js";
import { kcalFromKj, walkKcal, stepsFromKcal, meanPoints, missingSeconds, repairEntry } from "./calc.js";
import { pipAvailable, pipOpen, onPipChange, drawPip, togglePip } from "./pip.js";

const $ = (id) => document.getElementById(id);
const fmt1 = (n) => n.toFixed(1).replace(".", ",");
const fmtInt = (n) => Math.round(n).toLocaleString("fr-FR");
const fmt2 = (n) => n.toFixed(2).replace(".", ",");

// ---------- Mémoire du téléphone ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("bk." + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem("bk." + k, JSON.stringify(v)); },
};
const settings = Object.assign({ weight: 75, height: 175, sound: true }, store.get("settings", {}));
const saveSettings = () => store.set("settings", settings);
let customWorkouts = store.get("workouts", []);
let customRoutes = store.get("routes", []);

// ---------- Réglage manuel ----------
const MODES = {
  level: { min: 1, max: 20, step: 1, start: 5 },
  erg: { min: 50, max: 600, step: 10, start: 120 },
  res: { min: 0, max: 100, step: 5, start: 30 },
};
const manual = { mode: "level", values: { level: 5, erg: 120, res: 30 } };

function describe(s) {
  if (s.mode === "erg") return { val: Math.round(s.value), lbl: "watts visés" };
  if (s.mode === "res") return { val: Math.round(s.value), lbl: "% de résistance" };
  if (s.mode === "slope") return { val: fmt1(s.value), lbl: "% de pente" };
  return { val: s.value, lbl: `niveau · pente ${levelToSlope(s.value)} %` };
}

// ---------- État ----------
let bike = null;
let current = { mode: "level", value: 5 }; // ce qui est envoyé au vélo
let live = { watts: 0, cadence: null };
const session = {
  kind: "libre", // libre | seance | parcours
  running: false,
  started: false,
  elapsed: 0,
  distance: 0,
  speed: 0,
  energy: 0,
  wSum: 0, wN: 0, wMax: 0, cSum: 0, cN: 0,
  plan: null,
  adj: 0, // séance : réglage +/- ; parcours : difficulté
  lastIndex: -1,
  finished: false,
};

// ---------- Sons, vibrations, écran allumé ----------
let audio;
function beep(freq = 880, ms = 140) {
  if (!settings.sound) return;
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = freq;
    g.gain.value = 0.15;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + ms / 1000);
  } catch { /* pas de son */ }
}
const buzz = (p) => navigator.vibrate?.(p);
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && "wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* refusé */ }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  tick(); // rattrape tout de suite le temps passé en arrière-plan
  if (session.running) { wakeLock = null; keepAwake(true); }
});
function toast(msg, ms = 2500) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.id);
  toast.id = setTimeout(() => (t.hidden = true), ms);
}

// ---------- Envoi au vélo ----------
function apply(setting) {
  current = { ...setting };
  bike?.send(orderFor(current), current);
  renderDial();
}

// ---------- Connexion ----------
function setChip(state, text) {
  const c = $("linkBtn");
  c.className = "chip " + state;
  $("linkTxt").textContent = text;
}
async function onConnectClick() {
  if (bike) {
    if (!confirm(`Déconnecter ${bike.name} ? Le vélo repassera sur plat.`)) return;
    await bike.disconnect();
    bike = null;
    setChip("", "Connecter le vélo");
    return;
  }
  if (!bluetoothAvailable()) {
    toast("Bluetooth web indisponible : ouvre l'appli dans Chrome sur Android.", 5000);
    return;
  }
  setChip("", "Recherche…");
  try {
    attach(await connectBike());
  } catch (e) {
    setChip("", "Connecter le vélo");
    if (e?.name !== "NotFoundError") toast("Connexion impossible : " + (e?.message || e), 5000);
  }
}
function attach(b) {
  bike = b;
  setChip(b.demo ? "demo" : "ok", b.name);
  // Chaque mesure du vélo fait aussi avancer le chrono, même si Chrome ralentit les minuteries.
  b.onData((d) => { tick(); live = d; });
  b.onLink((s) => {
    $("lostBanner").hidden = s !== "lost";
    if (s === "lost") { tick(); live = { watts: 0, cadence: 0 }; }
    setChip(s === "lost" ? "lost" : b.demo ? "demo" : "ok", b.name);
    if (s === "back") toast("Vélo reconnecté");
  });
  apply(current);
}

// ---------- Programmes (séance / parcours) ----------
function programSetting() {
  const p = session.plan;
  if (session.kind === "seance") {
    const st = stepAt(p, session.elapsed);
    if (!st) return null;
    const { mode, value } = st.step;
    let v = value;
    if (mode === "erg") v = Math.round((value * (1 + 0.05 * session.adj)) / 5) * 5;
    if (mode === "level") v = Math.min(20, Math.max(1, value + session.adj));
    if (mode === "res") v = Math.min(100, Math.max(0, value + 5 * session.adj));
    return { mode, value: v };
  }
  if (session.kind === "parcours") {
    const sg = segAt(p, session.distance);
    if (!sg) return null;
    return { mode: "slope", value: Math.round(sg.seg.pct * session.adj) / 100 };
  }
  return null;
}

function startProgram(kind, plan) {
  if (session.started && !confirm("Arrêter l'entraînement en cours et lancer celui-ci ?")) return;
  if (session.started) finish(false);
  resetSession();
  session.kind = kind;
  session.plan = plan;
  session.adj = kind === "parcours" ? Number($("diff").value) : 0;
  session.lastIndex = -1;
  const s = programSetting();
  if (s) apply(s);
  $("modeBar").hidden = true;
  $("progInfo").hidden = false;
  start();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function tickProgram() {
  if (session.kind === "libre" || session.finished) return;
  const p = session.plan;
  const pos = session.kind === "seance" ? stepAt(p, session.elapsed) : segAt(p, session.distance);
  if (!pos) {
    session.finished = true;
    beep(660, 600); buzz([300, 100, 300]);
    toast(session.kind === "seance" ? "Séance terminée ! Bravo." : "Arrivée ! Bravo.", 4000);
    apply({ mode: "level", value: 1 });
    $("progNow").textContent = "Terminé — pédale tranquille";
    $("progLeft").textContent = "";
    $("progNext").textContent = "Appuie sur « Terminer » pour enregistrer";
    return;
  }
  if (pos.index !== session.lastIndex) {
    if (session.lastIndex !== -1) { beep(1040, 220); buzz(200); }
    session.lastIndex = pos.index;
    apply(programSetting());
  }
  // Bips d'annonce 3-2-1 avant le changement d'étape (séances)
  if (session.kind === "seance") {
    const left = Math.ceil(pos.end - session.elapsed);
    if (left <= 3 && left >= 1 && left !== tickProgram.lastBeep) { tickProgram.lastBeep = left; beep(660, 90); }
    if (left > 3) tickProgram.lastBeep = null;
  }
  renderProgram(pos);
}

function stepText(st) {
  if (!st) return "fin";
  const d = describe(st);
  return `${d.val} ${st.mode === "erg" ? "W" : st.mode === "level" ? "(niveau)" : "%"}`;
}

function renderProgram(pos) {
  const p = session.plan;
  if (session.kind === "seance") {
    const cur = programSetting();
    $("progNow").textContent = `Étape ${pos.index + 1}/${p.steps.length} · ${stepText(cur)}`;
    $("progLeft").textContent = fmtTime(pos.end - session.elapsed);
    const nx = p.steps[pos.index + 1];
    $("progNext").textContent = nx ? `Ensuite : ${stepText(nx)} pendant ${fmtTime(nx.sec)}` : "Dernière étape";
    $("progTotal").textContent = `reste ${fmtTime(workoutDuration(p) - session.elapsed)}`;
    drawWorkout($("wChart"), p, session.elapsed);
  } else {
    $("progNow").textContent = `Pente ${fmt1(pos.seg.pct)} % (difficulté ${session.adj} %)`;
    $("progLeft").textContent = `${Math.round(pos.end - session.distance)} m`;
    const nx = p.segs[pos.index + 1];
    $("progNext").textContent = nx ? `Ensuite : ${fmt1(nx.pct)} % sur ${nx.m} m` : "Dernier tronçon";
    $("progTotal").textContent = `reste ${fmt2((routeLength(p) - session.distance) / 1000)} km`;
    drawRoute($("rChart"), p, session.distance);
  }
}

// ---------- Session (chrono, distance, énergie) ----------
function resetSession() {
  Object.assign(session, {
    kind: "libre", running: false, started: false, elapsed: 0, distance: 0, speed: 0, energy: 0,
    wSum: 0, wN: 0, wMax: 0, cSum: 0, cN: 0, plan: null, adj: 0, lastIndex: -1, finished: false,
    track: [], startedAt: 0, lastSample: -1, estSec: 0,
  });
}
function start() {
  tick();
  session.startedAt = Date.now();
  session.started = true;
  session.running = true;
  keepAwake(true);
  if (!bike) toast("Pense à connecter le vélo (en haut à droite)", 3500);
  renderButtons();
}
function togglePause() {
  if (!session.started) {
    resetSession();
    session.kind = "libre";
    start();
    return;
  }
  tick();
  session.running = !session.running;
  keepAwake(session.running);
  renderButtons();
}
function finish(showSummary = true) {
  tick();
  const s = { ...session };
  const saved = showSummary && s.elapsed >= 60 ? saveHistory(s) : null;
  if (showSummary) showSum(s, saved);
  resetSession();
  keepAwake(false);
  $("modeBar").hidden = false;
  $("progInfo").hidden = true;
  setManualMode(manual.mode);
  renderButtons();
  renderWorkoutPick();
  renderRoutePick();
}

// Le temps vient toujours de l'horloge du téléphone. Chrome Android ralentit puis gèle une page en
// arrière-plan : au réveil, tout le temps écoulé est rattrapé, seconde par seconde.
const GAP_SEC = 10; // au-delà, les watts n'ont pas été mesurés : on prend la moyenne de la dernière minute
let lastTick = Date.now();
function tick() {
  const now = Date.now();
  const dt = Math.max(0, (now - lastTick) / 1000);
  lastTick = now;
  if (session.running) {
    let m = live;
    if (dt > GAP_SEC) {
      m = meanPoints(session.track.slice(-60)) ?? live;
      session.estSec += dt;
    }
    for (let left = dt; left > 0;) {
      const step = Math.min(1, left);
      left -= step;
      advance(step, m, now - left * 1000);
    }
    tickProgram();
    if (dt > 60) toast(`Appli endormie ${fmtTime(dt)} par Chrome : temps rattrapé. Ouvre la fenêtre flottante avant de partir.`, 7000);
  }
  cdTick(now);
  renderMetrics();
  if (pipOpen()) drawPip(pipData());
}
function advance(dt, m, at) {
  session.elapsed += dt;
  const w = m.watts || 0;
  session.energy += w * dt;
  session.wSum += w * dt;
  session.wN += dt;
  session.wMax = Math.max(session.wMax, w);
  if (m.cadence > 0) { session.cSum += m.cadence * dt; session.cN += dt; }
  let slope = 0;
  if (current.mode === "slope") slope = session.kind === "parcours" ? segAt(session.plan, session.distance)?.seg.pct ?? 0 : current.value;
  else if (current.mode === "level") slope = levelToSlope(current.value);
  const target = m.cadence === 0 && w === 0 ? 0 : speedFrom(w, slope, settings.weight + 10);
  session.speed += (target - session.speed) * Math.min(1, dt / 2.5);
  session.distance += session.speed * dt;
  // Un point par seconde de pédalage, horodaté à l'heure réelle (pour Strava)
  const sec = Math.floor(session.elapsed);
  if (sec > session.lastSample) {
    session.lastSample = sec;
    session.track.push([
      Math.round((at - session.startedAt) / 1000), Math.round(w), m.cadence ?? 0,
      Math.round(session.distance), Math.round(session.speed * 100) / 100, 0,
    ]);
  }
}

// ---------- Fenêtre flottante ----------
function pipData() {
  const kcal = kcalFromKj(session.energy / 1000);
  const d = {
    main: fmtTime(session.elapsed),
    label: !session.started ? "Chrono à l'arrêt" : session.running ? "Durée" : "En pause",
    left: [String(Math.round(live.watts || 0)), "watts"],
    right: [fmtInt(kcal), "kcal"],
    foot: `${describe(current).val} ${describe(current).lbl}`,
    paused: session.started && !session.running,
  };
  if (!$("lostBanner").hidden) d.foot = "Liaison perdue…";
  else if (session.kind !== "libre" && !session.finished) d.foot = `${$("progNow").textContent} · ${$("progLeft").textContent}`;
  else if (session.finished) d.foot = "Terminé !";
  if (cd.running) {
    if (session.started) d.foot = `Minuteur ${fmtTime(Math.ceil(cd.left))}`;
    else Object.assign(d, { main: fmtTime(Math.ceil(cd.left)), label: "Minuteur" });
  }
  return d;
}
async function onPipClick() {
  try { await togglePip(pipData()); }
  catch (e) { toast("Fenêtre flottante refusée : " + (e?.message || e), 6000); }
}

// ---------- Affichage ----------
function renderMetrics() {
  $("mWatts").textContent = Math.round(live.watts || 0);
  $("mCad").textContent = live.cadence == null ? "–" : live.cadence;
  $("mSpeed").textContent = fmt1(session.speed * 3.6);
  $("mTime").textContent = fmtTime(session.elapsed);
  $("mDist").textContent = fmt2(session.distance / 1000);
  const kcal = kcalFromKj(session.energy / 1000);
  $("mKcal").textContent = fmtInt(kcal);
  $("mSteps").textContent = fmtInt(toSteps(kcal));
  document.body.classList.toggle("paused", session.started && !session.running);
}
function renderDial() {
  const d = describe(current);
  $("setVal").textContent = d.val;
  $("setLbl").textContent = d.lbl;
  if (session.kind === "libre") {
    const m = MODES[current.mode];
    $("minus").disabled = !m || current.value <= m.min;
    $("plus").disabled = !m || current.value >= m.max;
  } else {
    $("minus").disabled = $("plus").disabled = session.finished;
  }
}
function renderButtons() {
  $("startBtn").textContent = !session.started ? "Démarrer" : session.running ? "Pause" : "Reprendre";
  $("stopBtn").hidden = !session.started;
}
function setManualMode(mode) {
  manual.mode = mode;
  document.querySelectorAll("#modeBar button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
  apply({ mode, value: manual.values[mode] });
}
function press(dir) {
  if (session.kind === "libre") {
    const m = MODES[manual.mode];
    const v = Math.min(m.max, Math.max(m.min, manual.values[manual.mode] + dir * m.step));
    manual.values[manual.mode] = v;
    apply({ mode: manual.mode, value: v });
  } else if (session.kind === "seance") {
    session.adj = Math.max(-10, Math.min(10, session.adj + dir));
    const s = programSetting();
    if (s) apply(s);
    toast(session.adj === 0 ? "Séance telle que prévue" : `Séance ${session.adj > 0 ? "+" : ""}${session.adj * 5} % (ERG) / ${session.adj > 0 ? "+" : ""}${session.adj} niveau`);
  } else {
    session.adj = Math.max(10, Math.min(150, session.adj + dir * 10));
    $("diff").value = session.adj;
    $("diffVal").textContent = session.adj + " %";
    const s = programSetting();
    if (s) apply(s);
    toast(`Difficulté ${session.adj} %`);
  }
}

// ---------- Graphiques ----------
const NS = "http://www.w3.org/2000/svg";
function el(tag, attrs) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}
const effort = (st) => (st.mode === "erg" ? st.value : st.mode === "level" ? 60 + st.value * 14 : 40 + st.value * 2.6);
function zoneColor(w) {
  if (w < 120) return "#5b8def";
  if (w < 160) return "#3ecf8e";
  if (w < 200) return "#ffd400";
  if (w < 240) return "#ff9f1a";
  return "#ff5a4f";
}
function drawWorkout(svg, w, t = -1) {
  svg.replaceChildren();
  const total = workoutDuration(w) || 1;
  const max = Math.max(...w.steps.map(effort), 150) * 1.1;
  let x = 0;
  for (const st of w.steps) {
    const wd = (st.sec / total) * 600;
    const h = (effort(st) / max) * 150;
    svg.append(el("rect", { x, y: 160 - h, width: Math.max(0.5, wd - 0.6), height: h, fill: zoneColor(effort(st)) }));
    x += wd;
  }
  if (t >= 0) {
    const cx = Math.min(600, (t / total) * 600);
    svg.append(el("rect", { x: 0, y: 0, width: cx, height: 160, fill: "rgba(0,0,0,.45)" }));
    svg.append(el("line", { x1: cx, x2: cx, y1: 0, y2: 160, stroke: "#fff", "stroke-width": 3 }));
  }
}
function drawRoute(svg, r, d = -1) {
  svg.replaceChildren();
  const pts = [[0, 0]];
  let dist = 0, alt = 0;
  for (const s of r.segs) { dist += s.m; alt += (s.m * s.pct) / 100; pts.push([dist, alt]); }
  const minA = Math.min(...pts.map((p) => p[1]));
  const maxA = Math.max(...pts.map((p) => p[1]), minA + 30);
  const X = (m) => (m / dist) * 600;
  const Y = (a) => 150 - ((a - minA) / (maxA - minA)) * 130;
  for (let i = 1; i < pts.length; i++) {
    const [d0, a0] = pts[i - 1], [d1, a1] = pts[i];
    const pct = r.segs[i - 1].pct;
    const c = pct < 0 ? "#5b8def" : pct < 3 ? "#3ecf8e" : pct < 6 ? "#ffd400" : pct < 9 ? "#ff9f1a" : "#ff5a4f";
    svg.append(el("polygon", { points: `${X(d0)},160 ${X(d0)},${Y(a0)} ${X(d1)},${Y(a1)} ${X(d1)},160`, fill: c }));
  }
  if (d >= 0) {
    const cx = Math.min(600, X(d));
    svg.append(el("rect", { x: 0, y: 0, width: cx, height: 160, fill: "rgba(0,0,0,.45)" }));
    svg.append(el("line", { x1: cx, x2: cx, y1: 0, y2: 160, stroke: "#fff", "stroke-width": 3 }));
  }
}

// ---------- Séances ----------
const allWorkouts = () => [...customWorkouts, ...PRESET_WORKOUTS];
function renderWorkoutPick(keepId) {
  const sel = $("wSelect");
  const id = keepId ?? sel.value;
  sel.replaceChildren();
  for (const w of allWorkouts()) {
    const o = new Option((w.custom ? "★ " : "") + w.name, w.id);
    sel.append(o);
  }
  if (id && allWorkouts().some((w) => w.id === id)) sel.value = id;
  const w = selectedWorkout();
  if (!w) return;
  if (!(session.kind === "seance" && session.plan?.id === w.id)) drawWorkout($("wChart"), w);
  const ergs = w.steps.filter((s) => s.mode === "erg");
  const avg = ergs.length ? Math.round(ergs.reduce((a, s) => a + s.value * s.sec, 0) / ergs.reduce((a, s) => a + s.sec, 0)) : null;
  $("wInfo").textContent = `${fmtTime(workoutDuration(w))} · ${w.steps.length} étapes${avg ? ` · ${avg} W en moyenne` : ""}. Pendant la séance, − / + rend tout plus facile ou plus dur.`;
}
const selectedWorkout = () => allWorkouts().find((w) => w.id === $("wSelect").value);

function parseDur(txt) {
  const m = String(txt).trim().match(/^(\d+)(?::(\d{1,2}))?$/);
  return m ? Number(m[1]) * 60 + Number(m[2] || 0) : NaN;
}
function openWorkoutEditor(base) {
  const ed = $("wEditor");
  const w = structuredClone(base);
  const isOwn = base.custom;
  if (!isOwn) { w.id = "c" + Date.now(); w.name = base.steps.length ? base.name + " (copie)" : "Ma séance"; w.custom = true; }
  ed.hidden = false;
  const draw = () => {
    ed.replaceChildren();
    const name = Object.assign(document.createElement("input"), { type: "text", value: w.name });
    name.oninput = () => (w.name = name.value);
    ed.append(name);
    const head = document.createElement("div");
    head.className = "erow w head";
    head.innerHTML = "<span>durée m:ss</span><span>type</span><span>valeur</span><span></span>";
    ed.append(head);
    w.steps.forEach((st, i) => {
      const row = document.createElement("div");
      row.className = "erow w";
      const dur = Object.assign(document.createElement("input"), { type: "text", value: fmtTime(st.sec), inputMode: "numeric" });
      dur.onchange = () => { const s = parseDur(dur.value); if (s > 0) st.sec = s; dur.value = fmtTime(st.sec); };
      const mode = document.createElement("select");
      [["erg", "Watts"], ["level", "Niveau"], ["res", "Résist. %"]].forEach(([v, t]) => mode.append(new Option(t, v)));
      mode.value = st.mode;
      mode.onchange = () => { st.mode = mode.value; st.value = MODES[st.mode].start; draw(); };
      const val = Object.assign(document.createElement("input"), { type: "number", value: st.value, min: MODES[st.mode].min, max: MODES[st.mode].max, step: MODES[st.mode].step });
      val.onchange = () => { const v = Number(val.value); st.value = Math.min(MODES[st.mode].max, Math.max(MODES[st.mode].min, v)); val.value = st.value; };
      const del = Object.assign(document.createElement("button"), { type: "button", textContent: "✕", className: "quiet" });
      del.onclick = () => { w.steps.splice(i, 1); draw(); };
      row.append(dur, mode, val, del);
      ed.append(row);
    });
    const bar = document.createElement("div");
    bar.className = "row";
    const add = Object.assign(document.createElement("button"), { type: "button", textContent: "+ Étape", className: "quiet" });
    add.onclick = () => { const last = w.steps.at(-1); w.steps.push(last ? { ...last } : { sec: 300, mode: "erg", value: 120 }); draw(); };
    const save = Object.assign(document.createElement("button"), { type: "button", textContent: "Enregistrer", className: "primary" });
    save.onclick = () => {
      if (!w.steps.length) return toast("Ajoute au moins une étape");
      customWorkouts = customWorkouts.filter((x) => x.id !== w.id);
      customWorkouts.unshift(w);
      store.set("workouts", customWorkouts);
      ed.hidden = true;
      renderWorkoutPick(w.id);
      toast("Séance enregistrée");
    };
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Annuler", className: "quiet" });
    cancel.onclick = () => { ed.hidden = true; };
    bar.append(add, save, cancel);
    if (isOwn) {
      const rm = Object.assign(document.createElement("button"), { type: "button", textContent: "Supprimer", className: "danger" });
      rm.onclick = () => {
        if (!confirm("Supprimer cette séance ?")) return;
        customWorkouts = customWorkouts.filter((x) => x.id !== w.id);
        store.set("workouts", customWorkouts);
        ed.hidden = true;
        renderWorkoutPick();
      };
      bar.append(rm);
    }
    ed.append(bar);
  };
  draw();
}

// ---------- Parcours ----------
let extraRoutes = [];
const allRoutes = () => [...extraRoutes, ...customRoutes, ...PRESET_ROUTES];
const selectedRoute = () => allRoutes().find((r) => r.id === $("rSelect").value);
function renderRoutePick(keepId) {
  const sel = $("rSelect");
  const id = keepId ?? sel.value;
  sel.replaceChildren();
  for (const r of allRoutes()) sel.append(new Option((r.custom ? "★ " : "") + r.name, r.id));
  if (id && allRoutes().some((r) => r.id === id)) sel.value = id;
  const r = selectedRoute();
  if (!r) return;
  if (!(session.kind === "parcours" && session.plan?.id === r.id)) drawRoute($("rChart"), r);
  const maxPct = Math.max(...r.segs.map((s) => s.pct));
  $("rInfo").textContent = `${fmt1(routeLength(r) / 1000)} km · ${routeClimb(r)} m de dénivelé + · pente max ${fmt1(maxPct)} %. Pendant le parcours, − / + change la difficulté.`;
}
function openRouteEditor(base) {
  const ed = $("rEditor");
  const r = structuredClone(base);
  const isOwn = base.custom;
  if (!isOwn) { r.id = "r" + Date.now(); r.name = base.segs.length ? base.name + " (copie)" : "Mon parcours"; r.custom = true; }
  ed.hidden = false;
  const draw = () => {
    ed.replaceChildren();
    const name = Object.assign(document.createElement("input"), { type: "text", value: r.name });
    name.oninput = () => (r.name = name.value);
    ed.append(name);
    const head = document.createElement("div");
    head.className = "erow r head";
    head.innerHTML = "<span>distance (m)</span><span>pente (%)</span><span></span>";
    ed.append(head);
    r.segs.forEach((s, i) => {
      const row = document.createElement("div");
      row.className = "erow r";
      const m = Object.assign(document.createElement("input"), { type: "number", value: s.m, min: 50, step: 50 });
      m.onchange = () => { s.m = Math.max(50, Number(m.value) || 50); m.value = s.m; };
      const p = Object.assign(document.createElement("input"), { type: "number", value: s.pct, min: -15, max: 20, step: 0.5 });
      p.onchange = () => { s.pct = Math.max(-15, Math.min(20, Number(p.value) || 0)); p.value = s.pct; };
      const del = Object.assign(document.createElement("button"), { type: "button", textContent: "✕", className: "quiet" });
      del.onclick = () => { r.segs.splice(i, 1); draw(); };
      row.append(m, p, del);
      ed.append(row);
    });
    const bar = document.createElement("div");
    bar.className = "row";
    const add = Object.assign(document.createElement("button"), { type: "button", textContent: "+ Tronçon", className: "quiet" });
    add.onclick = () => { r.segs.push({ m: 1000, pct: r.segs.at(-1)?.pct ?? 2 }); draw(); };
    const save = Object.assign(document.createElement("button"), { type: "button", textContent: "Enregistrer", className: "primary" });
    save.onclick = () => {
      if (!r.segs.length) return toast("Ajoute au moins un tronçon");
      customRoutes = customRoutes.filter((x) => x.id !== r.id);
      customRoutes.unshift(r);
      store.set("routes", customRoutes);
      ed.hidden = true;
      renderRoutePick(r.id);
      toast("Parcours enregistré");
    };
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Annuler", className: "quiet" });
    cancel.onclick = () => { ed.hidden = true; };
    bar.append(add, save, cancel);
    if (isOwn) {
      const rm = Object.assign(document.createElement("button"), { type: "button", textContent: "Supprimer", className: "danger" });
      rm.onclick = () => {
        if (!confirm("Supprimer ce parcours ?")) return;
        customRoutes = customRoutes.filter((x) => x.id !== r.id);
        store.set("routes", customRoutes);
        ed.hidden = true;
        renderRoutePick();
      };
      bar.append(rm);
    }
    ed.append(bar);
  };
  draw();
}

// ---------- Bilan ----------
const toSteps = (kcal) => Math.round(stepsFromKcal(kcal, settings.weight, settings.height) / 10) * 10;
const walk10k = () => walkKcal(10000, settings.weight, settings.height);
function renderWalkRef() {
  $("walkRef").textContent = `Pour toi, 10 000 pas à pied ≈ ${fmtInt(walk10k())} kcal (${settings.weight} kg, ${settings.height} cm). Calories estimées, à 10-15 % près.`;
}
function walkCompare(x) {
  const kcal = kcalFromKj(x.kj);
  const pct = Math.round((kcal / walk10k()) * 100);
  let txt = `≈ ${fmtInt(toSteps(kcal))} pas à pied, soit ${pct} % de 10 000 pas (${fmtInt(walk10k())} kcal).`;
  if (pct < 100 && kcal >= 10) txt += ` Encore ${fmtTime((x.sec * (walk10k() - kcal)) / kcal)} à ce rythme pour les égaler.`;
  return txt;
}
function summaryOf(s) {
  return {
    v: 2, // durée calée sur l'horloge
    estSec: Math.round(s.estSec || 0),
    id: "s" + (s.startedAt || Date.now()),
    start: new Date(s.startedAt || Date.now()).toISOString(),
    date: new Date().toISOString(),
    kind: s.kind,
    name: s.plan?.name ?? "Sortie libre",
    sec: Math.round(s.elapsed),
    km: s.distance / 1000,
    avgW: s.wN ? Math.round(s.wSum / s.wN) : 0,
    maxW: Math.round(s.wMax),
    avgC: s.cN ? Math.round(s.cSum / s.cN) : 0,
    kj: Math.round(s.energy / 1000),
  };
}
const MAX_TRACKS = 40; // les traces seconde par seconde des 40 dernières sorties
function saveHistory(s) {
  const entry = summaryOf(s);
  const h = store.get("history", []);
  h.unshift(entry);
  store.set("history", h.slice(0, 200));
  try {
    localStorage.setItem("bk.track." + entry.id, JSON.stringify(s.track));
  } catch {
    toast("Mémoire pleine : trace non gardée pour Strava", 4000);
  }
  // Ménage : on ne garde que les traces des sorties les plus récentes
  const keep = new Set(h.slice(0, MAX_TRACKS).map((x) => "bk.track." + x.id));
  Object.keys(localStorage).filter((k) => k.startsWith("bk.track.") && !keep.has(k)).forEach((k) => localStorage.removeItem(k));
  renderHistory();
  return entry;
}
const getTrack = (entry) => {
  try { return JSON.parse(localStorage.getItem("bk.track." + entry.id)); } catch { return null; }
};

// ---------- Export Strava (fichier TCX) ----------
async function exportStrava(entry) {
  const track = getTrack(entry);
  if (!track?.length) { toast("Pas de trace enregistrée pour cette sortie", 4000); return; }
  const name = tcxName(entry);
  const file = new File([buildTcx(entry, track)], name, { type: "application/vnd.garmin.tcx+xml" });
  // Téléchargement dans « Téléchargements » du téléphone
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $("stravaFile").textContent = name;
  $("stravaDlg").showModal();
}

function showSum(s, saved) {
  const x = saved ?? summaryOf(s);
  $("sumStrava").hidden = !saved;
  $("sumStrava").onclick = () => exportStrava(saved);
  $("sumBody").innerHTML = `<p>${x.name}</p><div class="sumgrid">
    <div><b>${fmtTime(x.sec)}</b><small>durée</small></div>
    <div><b>${fmt2(x.km)}</b><small>km (estimés)</small></div>
    <div><b>${x.avgW}</b><small>W moyens</small></div>
    <div><b>${x.maxW}</b><small>W max</small></div>
    <div><b>${x.avgC || "–"}</b><small>tr/min moyens</small></div>
    <div><b>${fmtInt(kcalFromKj(x.kj))}</b><small>kcal</small></div></div>
    <p>${walkCompare(x)}</p>
    ${x.estSec > 60 ? `<p class="hint">Appli endormie pendant ${fmtTime(x.estSec)} : la durée est exacte, les watts et calories de ce passage sont estimés.</p>` : ""}
    ${x.sec < 60 ? '<p class="hint">Moins d\'une minute : non enregistrée.</p>' : ""}`;
  $("summary").showModal();
}
function renderHistory() {
  const h = store.get("history", []);
  const box = $("history");
  box.replaceChildren();
  if (!h.length) { box.innerHTML = '<p class="hint">Aucun entraînement enregistré pour l\'instant.</p>'; return; }
  const week = h.filter((x) => Date.now() - new Date(x.date) < 7 * 864e5);
  const p = document.createElement("p");
  p.className = "hint";
  p.textContent = `7 derniers jours : ${week.length} sortie(s), ${fmtTime(week.reduce((a, x) => a + x.sec, 0))}, ${fmtInt(kcalFromKj(week.reduce((a, x) => a + x.kj, 0)))} kcal.`;
  box.append(p);
  for (const x of h.slice(0, 30)) {
    const d = document.createElement("div");
    d.className = "hist";
    const date = new Date(x.date).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    d.innerHTML = `<div class="t"></div><div class="d"></div>`;
    d.firstChild.textContent = `${x.name} — ${fmtTime(x.sec)}`;
    d.lastChild.textContent = `${date} · ${x.avgW} W moy · ${x.maxW} W max · ${fmt1(x.km)} km · ${fmtInt(kcalFromKj(x.kj))} kcal ≈ ${fmtInt(toSteps(kcalFromKj(x.kj)))} pas`;
    if (x.id && localStorage.getItem("bk.track." + x.id)) {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "strava", textContent: "Strava ↗" });
      b.onclick = () => exportStrava(x);
      d.prepend(b);
    }
    const missing = missingSeconds(x);
    if (missing) {
      const fix = document.createElement("div");
      fix.className = "fix";
      fix.textContent = `Entre le départ et la fin : ${fmtTime(x.sec + missing)} (${fmtTime(missing)} non comptées). `;
      const b = Object.assign(document.createElement("button"), { type: "button", className: "quiet", textContent: "Corriger" });
      b.onclick = () => fixEntry(x);
      fix.append(b);
      d.append(fix);
    }
    box.append(d);
  }
}

// Sorties d'avant la correction du chrono : on retrouve la durée réelle (départ → fin).
function fixEntry(x) {
  if (!confirm(`Passer cette sortie à ${fmtTime(x.sec + missingSeconds(x))} ? Les pauses éventuelles seront comptées aussi. Watts et calories du temps manquant seront estimés.`)) return;
  const r = repairEntry(x, getTrack(x));
  try { localStorage.setItem("bk.track." + x.id, JSON.stringify(r.track)); }
  catch { toast("Mémoire pleine : correction impossible", 4000); return; }
  store.set("history", store.get("history", []).map((h) => (h.id === x.id ? r.entry : h)));
  renderHistory();
  toast("Sortie corrigée");
}

// ---------- Minuteur ----------
const cd = { total: 600, left: 600, running: false, endAt: 0, lastBeep: null };
function renderCd() { $("cdShow").textContent = fmtTime(Math.ceil(cd.left)); $("cdStart").textContent = cd.running ? "Pause" : cd.left < cd.total ? "Reprendre" : "Lancer le minuteur"; }
function cdTick(now) {
  if (!cd.running) return;
  cd.left = Math.max(0, (cd.endAt - now) / 1000);
  const s = Math.ceil(cd.left);
  if (s <= 3 && s > 0 && s !== cd.lastBeep) { cd.lastBeep = s; beep(660, 90); }
  if (cd.left === 0) {
    cd.running = false;
    beep(880, 700); buzz([400, 150, 400, 150, 400]);
    toast("⏰ Minuteur terminé", 5000);
  }
  renderCd();
}

// ---------- Branchements ----------
$("linkBtn").onclick = onConnectClick;
$("demoBtn").onclick = async () => {
  if (bike) { await bike.disconnect(); }
  attach(demoBike());
  toast("Mode démo : un vélo simulé envoie des watts");
};
$("startBtn").onclick = togglePause;
$("stopBtn").onclick = () => { if (confirm("Terminer l'entraînement ?")) finish(true); };
$("sumClose").onclick = () => $("summary").close();
$("stravaClose").onclick = () => $("stravaDlg").close();
$("minus").onclick = () => press(-1);
$("plus").onclick = () => press(1);
document.querySelectorAll("#modeBar button").forEach((b) => (b.onclick = () => setManualMode(b.dataset.mode)));
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== "tab-" + b.dataset.tab));
}));

$("wSelect").onchange = () => { $("wEditor").hidden = true; renderWorkoutPick(); };
$("wStart").onclick = () => { const w = selectedWorkout(); if (w) startProgram("seance", w); };
$("wEdit").onclick = () => { const w = selectedWorkout(); if (w) openWorkoutEditor(w); };
$("wNew").onclick = () => openWorkoutEditor({ name: "", steps: [{ sec: 300, mode: "erg", value: 100 }, { sec: 600, mode: "erg", value: 150 }, { sec: 300, mode: "erg", value: 100 }] });

$("rSelect").onchange = () => { $("rEditor").hidden = true; renderRoutePick(); };
$("rStart").onclick = () => { const r = selectedRoute(); if (r) startProgram("parcours", r); };
$("rRandom").onclick = () => {
  const r = randomRoute(10 + Math.round(Math.random() * 10), 6 + Math.round(Math.random() * 6));
  r.id = "alea" + Date.now();
  extraRoutes = [r];
  renderRoutePick(r.id);
};
$("rNew").onclick = () => openRouteEditor({ name: "", segs: [{ m: 1000, pct: 0 }, { m: 2000, pct: 4 }, { m: 1000, pct: -2 }] });
$("diff").oninput = () => {
  $("diffVal").textContent = $("diff").value + " %";
  if (session.kind === "parcours") { session.adj = Number($("diff").value); const s = programSetting(); if (s) apply(s); }
};

$("cdPresets").onclick = (e) => {
  const m = Number(e.target.dataset.min);
  if (!m) return;
  document.querySelectorAll("#cdPresets button").forEach((b) => b.classList.toggle("on", b === e.target));
  Object.assign(cd, { total: m * 60, left: m * 60, running: false });
  renderCd();
};
$("cdStart").onclick = () => {
  tick();
  if (cd.left === 0) cd.left = cd.total;
  cd.running = !cd.running;
  if (cd.running) { cd.endAt = Date.now() + cd.left * 1000; cd.lastBeep = null; }
  renderCd();
};
$("cdReset").onclick = () => { cd.running = false; cd.left = cd.total; renderCd(); };

$("setWeight").value = settings.weight;
$("setWeight").onchange = () => { settings.weight = Math.min(200, Math.max(30, Number($("setWeight").value) || 75)); $("setWeight").value = settings.weight; saveSettings(); renderWalkRef(); renderHistory(); };
$("setHeight").value = settings.height;
$("setHeight").onchange = () => { settings.height = Math.min(220, Math.max(120, Number($("setHeight").value) || 175)); $("setHeight").value = settings.height; saveSettings(); renderWalkRef(); renderHistory(); };
$("setSound").checked = settings.sound;
$("setSound").onchange = () => { settings.sound = $("setSound").checked; saveSettings(); };

window.addEventListener("beforeunload", (e) => { if (session.started) e.preventDefault(); });

$("pipBtn").hidden = !pipAvailable();
$("pipBtn").onclick = onPipClick;
onPipChange((open) => ($("pipBtn").textContent = open ? "Fermer la fenêtre flottante" : "Fenêtre flottante"));

setInterval(tick, 250);
renderWorkoutPick();
renderRoutePick();
renderWalkRef();
renderHistory();
renderCd();
renderButtons();
renderDial();
if (!bluetoothAvailable()) toast("Ouvre cette appli dans Chrome sur Android pour le Bluetooth.", 5000);
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js");
