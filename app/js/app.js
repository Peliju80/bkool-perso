import { orderFor, levelToSlope } from "./protocol.js";
import { bluetoothAvailable, connectBike, demoBike } from "./ble.js";
import {
  PRESET_WORKOUTS, PRESET_ROUTES, randomRoute, workoutDuration, routeLength, routeClimb,
  stepAt, segAt, speedFrom, fmtTime, TEST_ID, scaleWorkout,
} from "./plans.js";
import { buildTcx, tcxName } from "./tcx.js";
import { kcalFromKj, walkKcal, stepsFromKcal, meanPoints, missingSeconds, repairEntry, best20Of, progress, weekly, levelFactor } from "./calc.js";
import { pipAvailable, pipOpen, onPipChange, drawPip, togglePip } from "./pip.js";
import { createSync } from "./sync.js";
import { chart } from "./charts.js";
import { pedalWatch, idleTail, trimIdle } from "./auto.js";

const LIBRE = "Séance home trainer Bkool";
const $ = (id) => document.getElementById(id);
const fmt1 = (n) => n.toFixed(1).replace(".", ",");
const fmtInt = (n) => Math.round(n).toLocaleString("fr-FR");
const fmt2 = (n) => n.toFixed(2).replace(".", ",");

// ---------- Mémoire du téléphone ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("bk." + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem("bk." + k, JSON.stringify(v)); },
};
const settings = Object.assign({ weight: 75, height: 175, ftp: null, sound: true }, store.get("settings", {}));
const saveSettings = () => store.set("settings", settings);
// Réglages déjà présents avant la synchro : ils comptent comme « modifiés », mais anciens
if (store.get("profilAt", null) === null && ["settings", "workouts", "routes"].some((k) => localStorage.getItem("bk." + k))) store.set("profilAt", 1);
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
let appliedAt = 0; // dernier changement de réglage
let recent = []; // mesures des 6 dernières secondes
const learned = store.get("levels", {}); // watts par tr/min mesurés à chaque niveau
const learnedDemo = {};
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
  if (document.visibilityState !== "visible") return saveDraft();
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
  if (setting.mode !== current.mode || setting.value !== current.value) appliedAt = Date.now();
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
    tick();
    bike = null;
    live = { watts: 0, cadence: null };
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
  b.onData((d) => {
    tick();
    live = d;
    learn(d, b.demo);
    if (!b.demo && !session.running && watch.feed(Date.now(), d.cadence > 20 || d.watts > 20)) autoStart();
  });
  b.onLink((s) => {
    $("lostBanner").hidden = s !== "lost";
    if (s === "lost") { tick(); live = { watts: 0, cadence: 0 }; recent = []; }
    setChip(s === "lost" ? "lost" : b.demo ? "demo" : "ok", b.name);
    if (s === "back") toast("Vélo reconnecté");
  });
  apply(current);
}

// Moyenne des dernières secondes, si on est en train de pédaler
function recentMean() {
  const l = recent.filter((r) => Date.now() - r.at < 6000);
  if (!l.length) return null;
  const avg = (k) => l.reduce((a, r) => a + r[k], 0) / l.length;
  const m = { watts: avg("watts"), cadence: avg("cadence") };
  return m.cadence > 40 && m.watts > 20 ? m : null;
}
// Apprend les watts obtenus à chaque niveau, une fois l'effort stabilisé (8 s après le changement)
function learn(d, demo) {
  const at = Date.now();
  recent = [...recent.filter((r) => at - r.at < 6000), { at, watts: d.watts, cadence: d.cadence ?? 0 }];
  if (current.mode !== "level" || at - appliedAt < 8000 || !(d.cadence > 40) || d.watts <= 20) return;
  const x = ((demo ? learnedDemo : learned)[current.value] ??= { k: 0, n: 0 });
  x.n = Math.min(200, x.n + 1);
  x.k += (d.watts / d.cadence - x.k) / x.n;
  if (!demo && x.n % 20 === 0) store.set("levels", learned);
}
function renderHint() {
  let txt = "";
  if (current.mode === "level") {
    const k = levelFactor(bike?.demo ? learnedDemo : learned, Number(current.value));
    const cad = Math.round((recentMean()?.cadence ?? 80) / 5) * 5;
    if (k) txt = `≈ ${Math.round((k * cad) / 5) * 5} W à ${cad} tr/min`;
  }
  if ($("setHint").textContent !== txt) $("setHint").textContent = txt;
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
  if (session.started && !confirm("Enregistrer la séance en cours et lancer celle-ci ?")) return;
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
    $("progNext").textContent = "Enregistré tout seul quand tu t'arrêtes";
    return;
  }
  if (pos.index !== session.lastIndex) {
    if (session.lastIndex !== -1) {
      beep(1040, 220); buzz(200);
      if (p.id === TEST_ID) session.adj = 0; // le réglage du test ne doit pas durcir le retour au calme
    }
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
    track: [], startedAt: 0, lastSample: -1, estSec: 0, demo: false, manual: false, endAt: 0,
  });
}
function start() {
  tick();
  session.startedAt = Date.now();
  session.started = true;
  session.demo = !!bike?.demo;
  session.running = true;
  keepAwake(true);
  if (!bike) toast("Pense à connecter le vélo (en haut à droite)", 3500);
  renderButtons();
}
function togglePause() {
  if (!session.started) {
    resetSession();
    start();
    session.manual = true;
    return;
  }
  setRunning(!session.running);
}
function setRunning(on) {
  tick();
  if (!session.started) return;
  session.running = on;
  if (!on) watch.block(Date.now());
  if (cd.owner) cdRun(on); // le minuteur suit la séance qu'il a lancée
  keepAwake(on);
  saveDraft();
  renderButtons();
}
// On pédale sans avoir rien lancé (ou en pause) : la séance part toute seule
const watch = pedalWatch();
function autoStart() {
  if (session.started) { setRunning(true); toast("Séance reprise"); return; }
  resetSession();
  start();
  toast("Séance démarrée : tout est enregistré", 4000);
}
// Copie de secours pendant la séance : si l'appli se ferme, elle est enregistrée à la réouverture
let draftAt = 0;
function saveDraft() {
  if (!session.started) return;
  draftAt = Date.now();
  try { store.set("draft", { ...session, endAt: draftAt }); } catch { /* mémoire pleine : la séance continue */ }
}
function recoverDraft() {
  const d = store.get("draft", null);
  if (d?.track?.length && d.elapsed >= 60) {
    const x = saveHistory(trimIdle(d));
    toast(`Séance interrompue retrouvée et enregistrée (${fmtTime(x.sec)})`, 7000);
  }
  localStorage.removeItem("bk.draft");
}
function finish(showSummary = true) {
  tick();
  if (session.started) endSession(showSummary); // tick() a pu la terminer
}
function endSession(showSummary) {
  const s = trimIdle(session);
  const saved = s.elapsed >= 60 ? saveHistory({ ...s }) : null;
  localStorage.removeItem("bk.draft");
  let newFtp = null;
  if (saved?.best20 && s.plan?.id === TEST_ID && session.elapsed >= 1800 && !s.demo) {
    newFtp = settings.ftp = Math.round(saved.best20 * 0.95);
    saveSettings();
    store.set("profilAt", Date.now());
    renderSettings();
  }
  if (showSummary) showSum(s, saved, newFtp);
  resetSession();
  watch.block(Date.now());
  if (cd.owner) cdStop();
  if (saved) sync.sync();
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
  // Séance lancée par le minuteur : elle s'arrête à l'heure prévue, même si l'appli dormait à ce moment-là
  const upTo = cd.running && cd.owner ? Math.min(now, cd.endAt) : now;
  const dt = Math.max(0, (upTo - lastTick) / 1000);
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
      advance(step, m, upTo - left * 1000, dt > GAP_SEC);
    }
    tickProgram();
    if (dt > 60) toast(`Appli endormie ${fmtTime(dt)} par Chrome : temps rattrapé. Ouvre la fenêtre flottante avant de partir.`, 7000);
    if (now - draftAt >= 10000) saveDraft();
  }
  cdTick(now);
  // Programme fini, ou chrono oublié : on enregistre quand les pédales sont arrêtées depuis un moment
  if (session.running) {
    const idle = idleTail(session.track);
    if (idle < session.track.length && idle >= (session.finished ? 30 : 300)) {
      endSession(true);
      toast("Tu ne pédales plus : séance enregistrée", 6000);
    }
  }
  renderMetrics();
  if (pipOpen()) drawPip(pipData());
}
function advance(dt, m, at, estimated) {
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
      Math.round(session.distance), Math.round(session.speed * 100) / 100, 0, ...(estimated ? [1] : []),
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
  renderHint();
  const rec = session.running ? "● Séance en cours, sauvegardée au fur et à mesure"
    : session.started ? "En pause : repart toute seule quand tu pédales"
    : "La séance démarre toute seule dès que tu pédales, vélo connecté";
  if ($("recLine").textContent !== rec) $("recLine").textContent = rec;
  document.body.classList.toggle("riding", session.started);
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
  // Passer en watts sans à-coup : on part de la puissance du moment
  const now = mode === "erg" && current.mode !== "erg" ? recentMean() : null;
  if (now) manual.values.erg = Math.min(MODES.erg.max, Math.max(MODES.erg.min, Math.round(now.watts / 10) * 10));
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
const allWorkouts = () => [...customWorkouts, ...PRESET_WORKOUTS.map((w) => scaleWorkout(w, settings.ftp))];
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
  $("wInfo").textContent = `${fmtTime(workoutDuration(w))} · ${w.steps.length} étapes${avg ? ` · ${avg} W en moyenne` : ""}. ${w.info ?? "Pendant la séance, − / + rend tout plus facile ou plus dur."}`;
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
      store.set("workouts", customWorkouts); touchProfile();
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
        store.set("workouts", customWorkouts); touchProfile();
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
      store.set("routes", customRoutes); touchProfile();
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
        store.set("routes", customRoutes); touchProfile();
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
    demo: !!s.demo,
    weight: settings.weight,
    estSec: Math.round(s.estSec || 0),
    id: "s" + (s.startedAt || Date.now()),
    start: new Date(s.startedAt || Date.now()).toISOString(),
    date: new Date(s.endAt || Date.now()).toISOString(),
    kind: s.kind,
    name: s.plan?.name ?? LIBRE,
    sec: Math.round(s.elapsed),
    km: s.distance / 1000,
    avgW: s.wN ? Math.round(s.wSum / s.wN) : 0,
    maxW: Math.round(s.wMax),
    avgC: s.cN ? Math.round(s.cSum / s.cN) : 0,
    kj: Math.round(s.energy / 1000),
  };
}
const MAX_TRACKS = 40; // les traces seconde par seconde des 40 dernières séances (toutes sont sur GitHub si relié)
const trackKey = (id) => "bk.track." + id;
const history = () => store.get("history", []);
function setHistory(list) {
  list.sort((a, b) => new Date(b.start ?? b.date) - new Date(a.start ?? a.date));
  store.set("history", list);
}
function updateEntry(id, patch) {
  setHistory(history().map((x) => (x.id === id ? { ...x, ...patch } : x)));
  sync.touch(id);
}
function saveTrack(id, track) {
  const data = JSON.stringify(track);
  // Mémoire pleine : on libère les plus vieilles traces déjà envoyées sur GitHub
  const old = history().filter((x) => x.id !== id && sync.isSynced(x.id) && localStorage.getItem(trackKey(x.id)));
  for (;;) {
    try { localStorage.setItem(trackKey(id), data); return true; }
    catch { if (!old.length) return false; localStorage.removeItem(trackKey(old.pop().id)); }
  }
}
function saveHistory(s) {
  const entry = summaryOf(s);
  entry.best20 = best20Of(entry, s.track);
  const known = history().some((x) => x.id === entry.id); // déjà récupérée depuis un autre onglet
  setHistory([entry, ...history().filter((x) => x.id !== entry.id)]);
  if (known) sync.touch(entry.id);
  localStorage.removeItem("bk.draft"); // libère la place pour la trace
  if (!saveTrack(entry.id, s.track)) toast("Mémoire pleine : trace non gardée pour Strava", 4000);
  // Ménage : seules les traces récentes, ou pas encore envoyées, restent sur l'appareil
  for (const x of history().slice(MAX_TRACKS)) if (sync.isSynced(x.id) || !sync.connected()) localStorage.removeItem(trackKey(x.id));
  renderBilan();
  return entry;
}
const localTrack = (id) => {
  try { return JSON.parse(localStorage.getItem(trackKey(id))); } catch { return null; }
};
/** Trace d'une séance : sur l'appareil, sinon sur GitHub. */
async function getTrack(entry) {
  const t = localTrack(entry.id);
  if (t) return t;
  try { return await sync.remoteTrack(entry.id); }
  catch { toast("Détail de la séance injoignable (réseau ?)", 4000); return null; }
}

// Séances d'avant cette version : identifiant, nom et record 20 min manquants
function migrate() {
  let changed = false;
  const list = history().map((x) => {
    const y = { ...x };
    y.id ??= "s" + Date.parse(x.date);
    if (y.name === "Sortie libre") y.name = LIBRE;
    if (y.best20 === undefined) y.best20 = best20Of(y, localTrack(y.id));
    if (JSON.stringify(x) !== JSON.stringify(y)) { changed = true; sync.touch(y.id); }
    return y;
  });
  if (changed) setHistory(list);
}

// ---------- Export Strava (fichier TCX) ----------
async function exportStrava(entry) {
  const track = await getTrack(entry);
  if (!track?.length) { toast("Pas de trace enregistrée pour cette séance", 4000); return; }
  const name = tcxName(entry);
  const file = new File([buildTcx(entry, track)], name, { type: "application/vnd.garmin.tcx+xml" });
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $("stravaFile").textContent = name;
  $("stravaDlg").showModal();
  updateEntry(entry.id, { strava: new Date().toISOString() });
  renderBilan();
  sync.sync();
}
function stravaBtn(x) {
  const b = Object.assign(document.createElement("button"), { type: "button", className: "strava", textContent: x.strava ? "Strava ✓" : "Strava ↗" });
  if (x.strava) b.title = "Fichier déjà créé le " + new Date(x.strava).toLocaleDateString("fr-FR");
  b.onclick = () => exportStrava(x);
  return b;
}

function sumGrid(x) {
  const cells = [
    [fmtTime(x.sec), "durée"], [fmt2(x.km), "km (estimés)"], [x.avgW, "W moyens"], [x.maxW, "W max"],
    [x.avgC || "–", "tr/min moyens"], [fmtInt(kcalFromKj(x.kj)), "kcal"],
  ];
  return `<div class="sumgrid">${cells.map(([v, l]) => `<div><b>${v}</b><small>${l}</small></div>`).join("")}</div>
    <p>${walkCompare(x)}</p>
    ${x.best20 ? `<p>Meilleure puissance tenue 20 min : <b>${x.best20} W</b></p>` : ""}
    ${x.estSec > 60 ? `<p class="hint">Appli endormie pendant ${fmtTime(x.estSec)} : la durée est exacte, les watts et calories de ce passage sont estimés.</p>` : ""}`;
}
function showSum(s, saved, newFtp) {
  const x = saved ?? summaryOf(s);
  $("sumStrava").hidden = !saved || x.demo;
  $("sumStrava").onclick = () => exportStrava(saved);
  $("sumTitle").textContent = x.name;
  $("sumBody").innerHTML = sumGrid(x) +
    (newFtp ? `<p><b>Test terminé.</b> Les séances sont maintenant réglées sur ta puissance seuil : ${newFtp} W.</p>` : "") +
    (x.sec < 60 ? "<p class=\"hint\">Moins d'une minute : non enregistrée.</p>" : "");
  if (!$("summary").open) $("summary").showModal();
}
const longDate = (x) => new Date(x.start ?? x.date).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function openDetail(x) {
  $("detTitle").textContent = x.name;
  $("detDate").textContent = longDate(x);
  $("detBody").innerHTML = sumGrid(x);
  $("detStrava").hidden = x.demo;
  $("detStrava").onclick = () => exportStrava(x);
  $("detDelete").onclick = () => {
    if (!confirm("Supprimer cette séance, sur tous tes appareils ?")) return;
    sync.forget(x.id);
    localStorage.removeItem(trackKey(x.id));
    setHistory(history().filter((h) => h.id !== x.id));
    $("detailDlg").close();
    renderBilan();
    sync.sync();
  };
  const box = $("detChart");
  box._ro?.disconnect();
  box.textContent = "Chargement de la courbe…";
  $("detailDlg").dataset.id = x.id;
  $("detailDlg").showModal();
  const track = await getTrack(x);
  if ($("detailDlg").dataset.id !== x.id) return;
  if (!track?.length) { box.textContent = "Pas de courbe enregistrée pour cette séance."; return; }
  // Un point par tranche, 200 au plus : lisible même sur une longue séance
  const size = Math.max(5, Math.ceil(track.length / 200));
  const pts = [];
  for (let i = 0; i < track.length; i += size) {
    const part = track.slice(i, i + size);
    const a = meanPoints(part);
    pts.push({ x: part[0][0], y: a.watts, tip: [`${Math.round(a.watts)} W`, `${a.cadence} tr/min · à ${fmtTime(part[0][0])}`] });
  }
  const total = pts.at(-1).x;
  const every = [60, 120, 300, 600, 900, 1800, 3600].find((v) => total / v <= 6) ?? 7200;
  const xTicks = [];
  for (let t = 0; t <= total; t += every) xTicks.push({ x: t, text: `${t / 60} min` });
  chart(box, pts, { xTicks, label: "Puissance pendant la séance, en watts" });
}

// ---------- Progrès ----------
/** 57 min, 1 h 05 */
function fmtDur(sec) {
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}
function renderProgress() {
  const all = history().filter((x) => !x.demo);
  $("progress").hidden = !all.length;
  if (!all.length) return;
  const p = progress(all);
  const weeks = weekly(all);
  const now = weeks.at(-1);
  const ref = p.recent ?? p.before;
  const plural = (n) => `${n} séance${n > 1 ? "s" : ""}`;
  const tiles = [
    [ref ? `${ref} W` : "–", "meilleure puissance 20 min", ref ? `${fmt1(ref / settings.weight)} W par kilo` : "fais le « Test 20 min »"],
    [fmtDur(now.sec), "cette semaine", `${plural(now.count)} · ${fmtInt(kcalFromKj(now.kj))} kcal`],
    [fmtDur(weeks.slice(-4).reduce((a, w) => a + w.sec, 0) / 4), "par semaine en moyenne", "sur 4 semaines"],
  ];
  $("tiles").innerHTML = tiles.map(([v, l, d]) => `<div><small>${l}</small><b>${v}</b><span>${d}</span></div>`).join("");

  let msg;
  if (p.pct != null) {
    const way = p.pct >= 2 ? "Tu progresses" : p.pct <= -2 ? "Un peu en dessous" : "Niveau stable";
    msg = `${way} : ${p.recent} W tenus 20 min ces 4 dernières semaines, contre ${p.before} W avant (${p.pct > 0 ? "+" : ""}${p.pct} %).`;
  } else if (p.recent) msg = `Point de départ : ${p.recent} W tenus 20 min. La comparaison viendra après 4 semaines.`;
  else if (p.before) msg = `Ton record est de ${p.before} W sur 20 min. Rien de mesuré sur 20 min ces 4 dernières semaines.`;
  else msg = "Pas encore de point de départ : fais la séance « Test 20 min », puis refais-la dans 4 à 6 semaines.";
  $("progMsg").textContent = msg;

  const day = (d) => new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  const best = all.filter((x) => x.best20).reverse();
  $("bestWrap").hidden = best.length < 2;
  if (best.length >= 2) {
    const pts = best.map((x) => ({ x: +new Date(x.start ?? x.date), y: x.best20, tip: [`${x.best20} W`, `${day(x.start ?? x.date)} · ${x.name}`] }));
    chart($("bestChart"), pts, { dots: true, xTicks: pts.map((q) => ({ x: q.x, text: day(q.x) })), label: "Meilleure puissance tenue 20 minutes, par séance" });
  }
  const mins = (w) => Math.round(w.sec / 60);
  chart($("weekChart"), weeks.map((w, i) => ({ x: i, y: mins(w), tip: [`${mins(w)} min`, `semaine du ${day(w.start)} · ${plural(w.count)}`] })),
    { type: "bar", xTicks: weeks.map((w, i) => ({ x: i, text: day(w.start) })), label: "Minutes de vélo par semaine" });
  $("weekTable").innerHTML = "<tr><th>Semaine du</th><th>Séances</th><th>Durée</th><th>kcal</th></tr>" +
    weeks.filter((w) => w.count).reverse().map((w) => `<tr><td>${day(w.start)}</td><td>${w.count}</td><td>${fmtDur(w.sec)}</td><td>${fmtInt(kcalFromKj(w.kj))}</td></tr>`).join("");
}

let shown = 30;
function renderHistory() {
  const h = history();
  const box = $("history");
  box.replaceChildren();
  if (!h.length) { box.innerHTML = "<p class=\"hint\">Aucune séance enregistrée pour l'instant.</p>"; return; }
  for (const x of h.slice(0, shown)) {
    const d = document.createElement("div");
    d.className = "hist";
    const open = Object.assign(document.createElement("button"), { type: "button", className: "open" });
    open.innerHTML = '<span class="t"></span><span class="d"></span>';
    open.firstChild.textContent = `${x.name} — ${fmtTime(x.sec)}${x.demo ? " (démo)" : ""}`;
    open.lastChild.textContent = `${longDate(x)} · ${x.avgW} W moy · ${fmt1(x.km)} km · ${fmtInt(kcalFromKj(x.kj))} kcal ≈ ${fmtInt(toSteps(kcalFromKj(x.kj)))} pas`;
    open.onclick = () => openDetail(x);
    d.append(open);
    if (!x.demo && (localStorage.getItem(trackKey(x.id)) || sync.isSynced(x.id))) d.append(stravaBtn(x));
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
  if (h.length > shown) {
    const more = Object.assign(document.createElement("button"), { type: "button", className: "quiet wide", textContent: "Voir les plus anciennes" });
    more.onclick = () => { shown += 50; renderHistory(); };
    box.append(more);
  }
}
function renderBilan() { renderProgress(); renderHistory(); }

// Séances d'avant la correction du chrono : on retrouve la durée réelle (départ → fin).
async function fixEntry(x) {
  if (!confirm(`Passer cette séance à ${fmtTime(x.sec + missingSeconds(x))} ? Les pauses éventuelles seront comptées aussi. Watts et calories du temps manquant seront estimés.`)) return;
  const r = repairEntry(x, await getTrack(x));
  if (!saveTrack(x.id, r.track)) { toast("Mémoire pleine : correction impossible", 4000); return; }
  updateEntry(x.id, { ...r.entry, best20: best20Of(r.entry, r.track) });
  renderBilan();
  toast("Séance corrigée");
  sync.sync();
}

// ---------- Synchronisation téléphone ↔ PC ----------
const sync = createSync({
  store,
  local: {
    entries: history,
    upsert(entry) {
      // La trace gardée ici peut être périmée (séance corrigée ailleurs) : elle sera relue sur GitHub
      localStorage.removeItem(trackKey(entry.id));
      setHistory([entry, ...history().filter((x) => x.id !== entry.id)]);
    },
    remove(id) { localStorage.removeItem(trackKey(id)); setHistory(history().filter((x) => x.id !== id)); },
    track: localTrack,
    profile: () => ({
      updated: store.get("profilAt", 0), weight: settings.weight, height: settings.height, ftp: settings.ftp,
      workouts: customWorkouts, routes: customRoutes,
    }),
    // Premier contact : on garde aussi les séances et parcours créés sur cet appareil,
    // et ses réglages s'ils sont plus récents que ceux du dépôt
    setProfile(p, first) {
      const merge = (theirs = [], mine) => [...theirs, ...(first ? mine.filter((x) => !theirs.some((y) => y.id === x.id)) : [])];
      customWorkouts = merge(p.workouts, customWorkouts);
      customRoutes = merge(p.routes, customRoutes);
      const added = customWorkouts.length + customRoutes.length > (p.workouts?.length ?? 0) + (p.routes?.length ?? 0);
      const mineAt = store.get("profilAt", 0);
      if (mineAt <= p.updated) Object.assign(settings, { weight: p.weight, height: p.height, ftp: p.ftp ?? null });
      store.set("settings", settings);
      store.set("workouts", customWorkouts);
      store.set("routes", customRoutes);
      store.set("profilAt", added ? Date.now() : Math.max(mineAt, p.updated));
      renderSettings();
      renderWorkoutPick();
      renderRoutePick();
    },
  },
  onStatus(s) {
    const on = s.state !== "off";
    $("syncOff").hidden = on;
    $("syncOn").hidden = !on;
    $("syncLine").className = "syncline " + s.state;
    $("syncTxt").textContent = !on ? "Séances gardées sur cet appareil seulement."
      : s.state === "ok" ? `Synchronisé à ${new Date(sync.lastSync()).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : s.msg;
    $("syncNow").textContent = on ? "Synchroniser" : "Relier mes appareils";
    $("syncNow").disabled = s.state === "busy";
    if (s.state === "ok") renderBilan();
  },
});
function touchProfile() {
  store.set("profilAt", Date.now());
  if (!session.started) sync.sync();
}
// Pas de synchro pendant une séance, seulement à la fin
const autoSync = () => { if (sync.connected() && !session.started && document.visibilityState === "visible") sync.sync(); };

// ---------- Minuteur ----------
// owner : le minuteur pilote la séance (il la met en pause et l'enregistre à la fin)
const cd = { total: 600, left: 600, running: false, endAt: 0, lastBeep: null, owner: false };
function cdRun(on) {
  cd.running = on;
  if (on) { cd.endAt = Date.now() + cd.left * 1000; cd.lastBeep = null; }
  renderCd();
}
function cdStop() { Object.assign(cd, { running: false, left: cd.total, owner: false }); renderCd(); }
function renderCd() { $("cdShow").textContent = fmtTime(Math.ceil(cd.left)); $("cdStart").textContent = cd.running ? "Pause" : cd.left < cd.total ? "Reprendre" : "Lancer le minuteur"; }
function cdTick(now) {
  if (!cd.running) return;
  cd.left = Math.max(0, (cd.endAt - now) / 1000);
  const s = Math.ceil(cd.left);
  if (s <= 3 && s > 0 && s !== cd.lastBeep) { cd.lastBeep = s; beep(660, 90); }
  if (cd.left === 0) {
    const owner = cd.owner;
    const endAt = cd.endAt;
    cdStop();
    beep(880, 700); buzz([400, 150, 400, 150, 400]);
    if (owner && session.started) {
      session.endAt = endAt;
      endSession(true);
      toast("⏰ Minuteur terminé : séance enregistrée", 6000);
    } else toast("⏰ Minuteur terminé", 5000);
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
$("stopBtn").onclick = () => { if (confirm("Terminer et enregistrer la séance ?")) finish(true); };
$("sumClose").onclick = () => $("summary").close();
$("detClose").onclick = () => $("detailDlg").close();
$("stravaClose").onclick = () => $("stravaDlg").close();
$("minus").onclick = () => press(-1);
$("plus").onclick = () => press(1);
document.querySelectorAll("#modeBar button").forEach((b) => (b.onclick = () => setManualMode(b.dataset.mode)));
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== "tab-" + name));
  document.body.classList.toggle("analyse", name === "bilan");
}
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
// Sur PC : ouverture directe sur le bilan, en grand
const isPc = matchMedia("(min-width: 900px) and (pointer: fine)").matches;
document.body.classList.toggle("pc", isPc);
if (isPc) showTab("bilan");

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
  cd.total = m * 60;
  cdStop();
};
$("cdStart").onclick = () => {
  tick();
  const on = !cd.running;
  if (on && !session.started) { resetSession(); start(); }
  // Minuteur lancé au milieu d'une séance démarrée à la main ou d'un programme : simple sonnerie
  if (on && !cd.owner) cd.owner = session.kind === "libre" && (!session.manual || session.elapsed < 120);
  if (cd.owner) setRunning(on); else cdRun(on);
};
$("cdReset").onclick = () => {
  cdStop();
  if (session.started) toast("Minuteur remis à zéro. La séance continue : « Terminer » pour l'enregistrer.", 5000);
};

function renderSettings() {
  $("setWeight").value = settings.weight;
  $("setHeight").value = settings.height;
  $("setFtp").value = settings.ftp ?? "";
  renderWalkRef();
}
// Enregistré dès que la valeur tapée est plausible : sur téléphone, on ferme souvent sans toucher ailleurs.
// Une valeur hors limites est ignorée, l'ancienne revient à l'écran.
function settingInput(id, key, min, max, optional) {
  const keep = () => {
    const txt = $(id).value.trim();
    const v = txt ? Math.round(Number(txt)) : null;
    if (v === null ? !optional : !(v >= min && v <= max)) return;
    if (settings[key] === v) return;
    settings[key] = v;
    saveSettings();
    store.set("profilAt", Date.now());
    renderWalkRef();
  };
  $(id).oninput = keep;
  $(id).onchange = () => {
    keep();
    renderSettings();
    renderWorkoutPick();
    renderBilan();
    toast(`Enregistré : ${settings.weight} kg, ${settings.height} cm${settings.ftp ? `, seuil ${settings.ftp} W` : ""}`);
    autoSync();
  };
}
settingInput("setWeight", "weight", 30, 200);
settingInput("setHeight", "height", 120, 220);
settingInput("setFtp", "ftp", 60, 500, true);

$("syncNow").onclick = () => { if (sync.connected()) sync.sync(); else $("syncBox").scrollIntoView({ behavior: "smooth" }); };
$("tokenBtn").onclick = async () => {
  const t = $("token").value.trim();
  if (!t) return toast("Colle d'abord ta clé GitHub");
  $("tokenBtn").disabled = true;
  try {
    if (await sync.connect(t)) { $("token").value = ""; toast("Appareil relié : séances synchronisées", 4000); }
  } catch (e) {
    toast(e instanceof TypeError ? "Connexion impossible : vérifie le réseau." : e.message, 7000);
  }
  $("tokenBtn").disabled = false;
};
$("tokenOff").onclick = () => { if (confirm("Ne plus synchroniser cet appareil ? Les séances déjà enregistrées restent.")) sync.disconnect(); };
window.addEventListener("online", autoSync);
document.addEventListener("visibilitychange", autoSync);
setInterval(autoSync, 60000);

$("setSound").checked = settings.sound;
$("setSound").onchange = () => { settings.sound = $("setSound").checked; saveSettings(); };

window.addEventListener("beforeunload", (e) => { if (session.started) e.preventDefault(); });

$("pipBtn").hidden = !pipAvailable();
$("pipBtn").onclick = onPipClick;
onPipChange((open) => ($("pipBtn").textContent = open ? "Fermer la fenêtre flottante" : "Fenêtre flottante"));

navigator.storage?.persist?.().catch(() => {}); // demande à Chrome de ne jamais faire le ménage dans nos données
setInterval(tick, 250);
renderWorkoutPick();
renderRoutePick();
renderSettings();
migrate();
recoverDraft();
renderBilan();
sync.sync();
renderCd();
renderButtons();
renderDial();
if (!bluetoothAvailable()) toast("Ouvre cette appli dans Chrome sur Android pour le Bluetooth.", 5000);
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js");
