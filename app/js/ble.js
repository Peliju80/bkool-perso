// Connexion Bluetooth au vélo (Web Bluetooth, Chrome Android) + vélo de démonstration.
import { UUID, parsePower, parseBkoolCadence, safeOrder, levelToSlope } from "./protocol.js";

const WRITE_GAP_MS = 250; // au moins 250 ms entre deux écritures
const RECONNECT_MS = [1000, 2000, 4000, 8000, 10000];

/** Interface commune : { name, onData(fn), onLink(fn), send(order, setting), disconnect() } */
function emitter() {
  const subs = { data: [], link: [] };
  return {
    on: (t, fn) => subs[t].push(fn),
    emit: (t, ...a) => subs[t].forEach((fn) => {
      try { fn(...a); } catch (e) { console.error(e); }
    }),
  };
}

export const bluetoothAvailable = () => !!navigator.bluetooth;

export async function connectBike() {
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ namePrefix: "Bkool" }, { namePrefix: "BKOOL" }, { namePrefix: "bkool" }],
    optionalServices: [UUID.bkoolService, UUID.powerService, UUID.deviceInfo],
  });
  const ev = emitter();
  let writeChar = null;
  let cadence = null;
  let lastCadenceAt = 0;
  let closing = false;
  let linkDown = false;

  function onNotify(e) {
    const uuid = e.target.uuid.toLowerCase();
    const view = e.target.value;
    if (uuid === UUID.bkoolNotify6) {
      const c = parseBkoolCadence(view);
      if (c !== null) { cadence = c; lastCadenceAt = Date.now(); }
    } else if (uuid === UUID.powerMeasurement) {
      const { watts } = parsePower(view);
      const cad = Date.now() - lastCadenceAt > 3000 ? 0 : cadence;
      ev.emit("data", { watts: Math.max(0, watts), cadence: cad });
    }
  }

  async function setUp() {
    const server = await device.gatt.connect();
    const bkool = await server.getPrimaryService(UUID.bkoolService);
    writeChar = await bkool.getCharacteristic(UUID.bkoolWrite);
    const power = await server.getPrimaryService(UUID.powerService);
    const chars = [
      await power.getCharacteristic(UUID.powerMeasurement),
      await bkool.getCharacteristic(UUID.bkoolNotify4),
      await bkool.getCharacteristic(UUID.bkoolNotify6),
    ];
    for (const c of chars) {
      c.removeEventListener("characteristicvaluechanged", onNotify);
      c.addEventListener("characteristicvaluechanged", onNotify);
      await c.startNotifications();
    }
  }

  // File d'envoi « le dernier ordre gagne » : un appui rapide ne crée pas de file d'attente.
  let pending = null;
  let lastOrder = null;
  let timer = null;
  let lastWrite = 0;
  async function flush() {
    timer = null;
    if (!pending || linkDown || !writeChar) return;
    const order = pending;
    pending = null;
    lastWrite = Date.now();
    try {
      await writeChar.writeValueWithoutResponse(order);
    } catch (e) {
      console.warn("écriture ratée", e);
      if (!pending) pending = order;
    }
    if (pending) schedule();
  }
  function schedule() {
    if (timer || closing) return;
    timer = setTimeout(flush, Math.max(0, lastWrite + WRITE_GAP_MS - Date.now()));
  }

  function reconnect(attempt = 0) {
    setTimeout(async () => {
      if (closing) return;
      try {
        await setUp();
        linkDown = false;
        ev.emit("link", "back");
        if (lastOrder) { pending = lastOrder; schedule(); }
      } catch {
        reconnect(attempt + 1);
      }
    }, RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)]);
  }
  device.addEventListener("gattserverdisconnected", () => {
    if (closing || linkDown) return;
    linkDown = true;
    ev.emit("link", "lost");
    reconnect();
  });

  try {
    await setUp();
  } catch (e) {
    device.gatt.disconnect();
    throw e;
  }

  return {
    name: device.name || "Bkool",
    demo: false,
    onData: (fn) => ev.on("data", fn),
    onLink: (fn) => ev.on("link", fn),
    send(order) {
      lastOrder = order;
      pending = order;
      schedule();
    },
    async disconnect() {
      closing = true;
      clearTimeout(timer);
      try {
        if (device.gatt.connected && writeChar) {
          await new Promise((r) => setTimeout(r, Math.max(0, lastWrite + WRITE_GAP_MS - Date.now())));
          await writeChar.writeValueWithoutResponse(safeOrder());
        }
      } catch { /* on ferme quand même */ }
      device.gatt.disconnect();
    },
  };
}

/** Vélo simulé : pour essayer l'appli sans le vélo. */
export function demoBike() {
  const ev = emitter();
  let setting = { mode: "level", value: 1 };
  let watts = 0;
  const t0 = Date.now();
  const id = setInterval(() => {
    const t = (Date.now() - t0) / 1000;
    const cadence = Math.round(86 + 6 * Math.sin(t / 7) + Math.random() * 3);
    let target;
    if (setting.mode === "erg") target = setting.value;
    else if (setting.mode === "res") target = 40 + setting.value * 2.6;
    else {
      const slope = setting.mode === "slope" ? setting.value : levelToSlope(setting.value);
      target = Math.max(30, 110 + slope * 18);
    }
    watts += (target - watts) * 0.35;
    ev.emit("data", { watts: Math.max(0, Math.round(watts + (Math.random() - 0.5) * 8)), cadence });
  }, 500);
  return {
    name: "Vélo de démo",
    demo: true,
    onData: (fn) => ev.on("data", fn),
    onLink: (fn) => ev.on("link", fn),
    send(order, s) { if (s) setting = s; },
    async disconnect() { clearInterval(id); },
  };
}
