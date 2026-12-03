// Langue Bluetooth du Bkool Smart Bike (« BkoolFBike »).
// Commandes : pages ANT+ FE-C de 8 octets écrites sur la caractéristique f03ee002.
// Particularité Bkool : l'octet 1 vaut 0x25 ; les octets inutilisés valent 0xFF.
// Mesures : watts sur Cycling Power Measurement (0x2A63), cadence sur f03ee006.

export const UUID = {
  bkoolService: "f03eee01-4910-473c-be46-960948c2f59c",
  bkoolWrite: "f03ee002-4910-473c-be46-960948c2f59c",
  bkoolNotify4: "f03ee004-4910-473c-be46-960948c2f59c",
  bkoolNotify6: "f03ee006-4910-473c-be46-960948c2f59c",
  powerService: "00001818-0000-1000-8000-00805f9b34fb",
  powerMeasurement: "00002a63-0000-1000-8000-00805f9b34fb",
  deviceInfo: "0000180a-0000-1000-8000-00805f9b34fb",
};

const BKOOL_TAG = 0x25;
const CRR = 0x50; // coefficient de roulement 0,004 (unité ANT+ : 5e-5)

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function fecPage(pageNumber, tail) {
  const bytes = new Uint8Array(8).fill(0xff);
  bytes[0] = pageNumber;
  bytes[1] = BKOOL_TAG;
  bytes.set(tail, 8 - tail.length);
  return bytes;
}

/** Page 0x30 : résistance en % du maximum (0-100), par pas de 0,5 %. */
export function basicResistance(pct) {
  return fecPage(0x30, [Math.round(clamp(pct, 0, 100) * 2)]);
}

/** Page 0x31 : puissance cible (mode ERG) en watts, par quarts de watt. */
export function targetPower(watts) {
  const q = Math.round(clamp(watts, 0, 2000) * 4);
  return fecPage(0x31, [q & 0xff, q >> 8]);
}

/** Page 0x33 : pente simulée en % (-200 à +200), par centièmes, décalée de 200 %. */
export function trackResistance(slopePct) {
  const g = Math.round((clamp(slopePct, -200, 200) + 200) * 100);
  return fecPage(0x33, [g & 0xff, g >> 8, CRR]);
}

/** Commande correspondant à un réglage { mode: 'level'|'erg'|'res'|'slope', value }. */
export function orderFor({ mode, value }) {
  if (mode === "erg") return targetPower(value);
  if (mode === "res") return basicResistance(value);
  if (mode === "slope") return trackResistance(value);
  return trackResistance(levelToSlope(value)); // 'level'
}

/** Niveau 1 = plat, niveau 20 = 19 % de pente. */
export const levelToSlope = (level) => clamp(level, 1, 20) - 1;

/** Commande « sans danger » envoyée en partant : route plate. */
export const safeOrder = () => trackResistance(0);

/** Watts (+ données de pédalier si présentes) depuis 0x2A63. */
export function parsePower(view) {
  const flags = view.getUint16(0, true);
  const watts = view.getInt16(2, true);
  let o = 4;
  if (flags & 0x01) o += 1;
  if (flags & 0x04) o += 2;
  if (flags & 0x10) o += 6;
  let crank = null;
  if (flags & 0x20 && view.byteLength >= o + 4) {
    crank = { revs: view.getUint16(o, true), time: view.getUint16(o + 2, true) };
  }
  return { watts, crank };
}

/** Cadence Bkool (f03ee006) : 5 octets, u16 LE à l'octet 2, en 1/36 tr/min. */
export function parseBkoolCadence(view) {
  if (view.byteLength !== 5) return null;
  const raw = view.getUint16(2, true);
  if (raw === 0) return 0;
  const rpm = raw / 36;
  return rpm < 255 ? Math.round(rpm) : null;
}

export const toHex = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
