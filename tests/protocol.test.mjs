import assert from "node:assert/strict";
import { basicResistance, targetPower, trackResistance, parseBkoolCadence, toHex, orderFor } from "../app/js/protocol.js";
import { speedFrom, stepAt, segAt, PRESET_WORKOUTS, PRESET_ROUTES } from "../app/js/plans.js";
// Exemples réels relevés sur un Smart Bike (issue bkool-control #1) : 3025FFFFFFFFFF00
assert.equal(toHex(basicResistance(0)), "30 25 FF FF FF FF FF 00");
assert.equal(toHex(basicResistance(50)), "30 25 FF FF FF FF FF 64");
assert.equal(toHex(targetPower(150)), "31 25 FF FF FF FF 58 02"); // 600 quarts de W
assert.equal(toHex(trackResistance(0)), "33 25 FF FF FF 20 4E 50"); // 20000 = 0 %
assert.equal(toHex(trackResistance(5)), "33 25 FF FF FF 14 50 50"); // 20500
assert.equal(toHex(trackResistance(-3)), "33 25 FF FF FF F4 4C 50"); // 19700
assert.equal(toHex(orderFor({ mode: "level", value: 1 })), toHex(trackResistance(0)));
const dv = new DataView(new Uint8Array([0, 0, 0xe8, 0x0b, 0]).buffer); // 3048/36 = 84,7
assert.equal(parseBkoolCadence(dv), 85);
const v = speedFrom(200, 0, 85) * 3.6; assert.ok(v > 30 && v < 36, "200 W à plat ≈ 33 km/h : " + v);
const vc = speedFrom(200, 8, 85) * 3.6; assert.ok(vc > 8 && vc < 13, "200 W à 8 % ≈ 10 km/h : " + vc);
const vd = speedFrom(0, -5, 85) * 3.6; assert.ok(vd > 40, "roue libre à -5 % : " + vd);
assert.equal(stepAt(PRESET_WORKOUTS[0], 0).index, 0);
assert.equal(stepAt(PRESET_WORKOUTS[0], 301).index, 1);
assert.equal(stepAt(PRESET_WORKOUTS[0], 99999), null);
assert.equal(segAt(PRESET_ROUTES[0], 2500).index, 1);
console.log("OK : tous les tests passent");

// --- Export Strava (TCX)
import { buildTcx, tcxName } from "../app/js/tcx.js";
const entry = { start: "2026-12-03T17:30:00.000Z", sec: 3, kj: 1, avgW: 150, avgC: 85, name: "Test <&>" };
const xml = buildTcx(entry, [[0, 140, 84, 0, 8.1, 0], [1, 150, 85, 8, 8.2, 0], [2, 160, 86, 16, 8.3, 0]]);
assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
assert.equal((xml.match(/<Trackpoint>/g) || []).length, 3);
assert.ok(xml.includes("<Time>2026-12-03T17:30:02Z</Time>"));
assert.ok(xml.includes("<ns3:Watts>160</ns3:Watts>"));
assert.ok(xml.includes("Test &lt;&amp;&gt;"));
assert.ok(!xml.includes("HeartRateBpm"), "pas de FC sans ceinture");
assert.match(tcxName(entry), /^bkool-2026-12-03-\d\dh30\.tcx$/);
console.log("OK : export Strava");
