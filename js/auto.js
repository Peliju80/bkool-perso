// Une séance ne doit jamais dépendre d'un bouton oublié : démarrage au pédalage, fin à l'arrêt.

/** Dit quand démarrer (ou reprendre) la séance d'après les mesures du vélo. */
export function pedalWatch({ startMs = 5000, stillMs = 3000, forceMs = 180000 } = {}) {
  let since = null, still = null, last = 0, armed = true, blockedAt = 0;
  return {
    // Après « Pause » ou « Terminer » : on attend un arrêt des pédales, ou 3 min de pédalage malgré tout
    block(now) { armed = false; since = still = null; blockedAt = now; },
    feed(now, pedalling) {
      if (now - last > 5000) since = still = null; // trou dans les mesures
      last = now;
      if (!pedalling) {
        since = null;
        still ??= now;
        if (now - still >= stillMs) armed = true;
        return false;
      }
      still = null;
      if (now - blockedAt >= forceMs) armed = true;
      since ??= now;
      return armed && now - since >= startMs;
    },
  };
}

/** Secondes sans pédaler à la fin de la trace. */
export function idleTail(track) {
  let n = 0;
  while (n < track.length && !track[track.length - 1 - n][1] && !track[track.length - 1 - n][2]) n++;
  return n;
}

/** Retire l'attente finale (plus d'une minute sans pédaler) : chrono oublié après la séance. */
export function trimIdle(s) {
  const n = idleTail(s.track);
  if (n <= 60 || n === s.track.length) return s;
  const track = s.track.slice(0, -n);
  return { ...s, track, elapsed: s.elapsed - n, wN: s.wN - n, endAt: s.startedAt + track.at(-1)[0] * 1000 };
}
