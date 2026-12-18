// Sliding-window rate limiter kept in memory. shortcut: per process; move to shared storage before running several instances.
export function createLimiter({ windowMs, max, maxKeys = 50_000 }) {
  const hits = new Map(); // key -> sorted timestamps within the window
  const prune = (key, now) => {
    const t = hits.get(key);
    if (!t) return [];
    while (t.length && now - t[0] >= windowMs) t.shift();
    if (!t.length) hits.delete(key);
    return t;
  };
  const timer = setInterval(() => { const now = Date.now(); for (const k of [...hits.keys()]) prune(k, now); }, windowMs);
  timer.unref?.();
  return {
    // true = allowed (and counted), false = over the limit.
    take(key) {
      const now = Date.now();
      const t = prune(key, now);
      if (t.length >= max) return false;
      if (!hits.has(key)) {
        if (hits.size >= maxKeys) hits.delete(hits.keys().next().value); // bounded memory: drop the oldest key
        hits.set(key, t);
      }
      t.push(now);
      return true;
    },
    // ms until the next request for key would be allowed (0 if allowed now).
    retryAfter(key) { const now = Date.now(); const t = prune(key, now); return t.length < max ? 0 : windowMs - (now - t[0]); },
    reset(key) { hits.delete(key); },
    close() { clearInterval(timer); },
  };
}
