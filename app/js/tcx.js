// Fichier TCX (Garmin Training Center) que Strava importe : watts, cadence, distance, vitesse.
// Un point par seconde : [secondes depuis le départ (heure réelle), watts, cadence, distance m, vitesse m/s, fc]

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);

export function buildTcx(entry, track) {
  const t0 = new Date(entry.start ?? entry.date).getTime();
  const pts = track.length ? track : [[0, 0, 0, 0, 0, 0]];
  const last = pts[pts.length - 1];
  const hrs = pts.map((p) => p[5]).filter((v) => v > 0);
  const lapHr = hrs.length
    ? `<AverageHeartRateBpm><Value>${Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length)}</Value></AverageHeartRateBpm>` +
      `<MaximumHeartRateBpm><Value>${Math.max(...hrs)}</Value></MaximumHeartRateBpm>`
    : "";
  const maxSpeed = Math.max(0, ...pts.map((p) => p[4] || 0));
  const points = pts.map(([t, w, cad, dist, spd, hr]) =>
    `<Trackpoint><Time>${iso(t0 + t * 1000)}</Time><DistanceMeters>${Math.round(dist)}</DistanceMeters>` +
    (hr > 0 ? `<HeartRateBpm><Value>${Math.round(hr)}</Value></HeartRateBpm>` : "") +
    `<Cadence>${Math.min(254, Math.max(0, Math.round(cad || 0)))}</Cadence>` +
    `<Extensions><ns3:TPX><ns3:Speed>${(spd || 0).toFixed(2)}</ns3:Speed><ns3:Watts>${Math.max(0, Math.round(w || 0))}</ns3:Watts></ns3:TPX></Extensions></Trackpoint>`
  ).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
<Activities><Activity Sport="Biking"><Id>${iso(t0)}</Id>
<Lap StartTime="${iso(t0)}"><TotalTimeSeconds>${entry.sec}</TotalTimeSeconds><DistanceMeters>${Math.round(last[3])}</DistanceMeters><MaximumSpeed>${maxSpeed.toFixed(2)}</MaximumSpeed><Calories>${entry.kj}</Calories>${lapHr}<Intensity>Active</Intensity>${entry.avgC ? `<Cadence>${entry.avgC}</Cadence>` : ""}<TriggerMethod>Manual</TriggerMethod>
<Track>
${points}
</Track>
<Extensions><ns3:LX><ns3:AvgWatts>${entry.avgW}</ns3:AvgWatts></ns3:LX></Extensions></Lap>
<Notes>${esc(entry.name)}${entry.name.includes("home trainer") ? "" : " — home trainer Bkool"}</Notes></Activity></Activities></TrainingCenterDatabase>
`;
}

/** Nom de fichier : bkool-2026-12-03-18h30.tcx */
export function tcxName(entry) {
  const d = new Date(entry.start ?? entry.date);
  const p = (n) => String(n).padStart(2, "0");
  return `bkool-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}h${p(d.getMinutes())}.tcx`;
}
