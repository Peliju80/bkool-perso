// Démarrage au pédalage, fin à l'arrêt.
import assert from "node:assert/strict";
import { pedalWatch, idleTail, trimIdle } from "../app/js/auto.js";

const play = (w, t0, sec, on) => { for (let i = 0; i <= sec; i++) if (w.feed(t0 + i * 1000, on)) return i; return null; };
let w = pedalWatch();
assert.equal(play(w, 1e6, 60, false), null);
assert.equal(play(w, 1.1e6, 60, true), 5, "part après 5 s de pédalage");
w.block(2e6);
assert.equal(play(w, 2e6, 170, true), null, "pas de redémarrage si on finit de rouler après « Terminer »");
assert.equal(play(w, 2.171e6, 60, true), 9, "mais au bout de 3 min, on enregistre quand même");
w.block(3e6);
play(w, 3e6, 4, false);
assert.equal(play(w, 3.005e6, 60, true), 5, "repart après un vrai arrêt");

const pts = (n, watts) => Array.from({ length: n }, (_, i) => [i, watts, watts ? 80 : 0, 0, 0, 0]);
const track = [...pts(600, 150), ...pts(120, 0).map((p, i) => [600 + i, ...p.slice(1)])];
assert.equal(idleTail(track), 120);
const s = trimIdle({ track, elapsed: 720, wN: 720, startedAt: 1000 });
assert.deepEqual([s.elapsed, s.wN, s.track.length, s.endAt], [600, 600, 600, 600000]);
assert.equal(trimIdle({ track: track.slice(0, 640), elapsed: 640, wN: 640 }).elapsed, 640, "petit arrêt gardé");
assert.equal(trimIdle({ track: pts(300, 0), elapsed: 300, wN: 300 }).elapsed, 300, "sans vélo : durée gardée");
console.log("OK : séance automatique");
