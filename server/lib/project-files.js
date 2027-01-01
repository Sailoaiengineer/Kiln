// Keep the original map entry alive across renames. Y.Text operations from
// peers that still know the old path then merge into the same shared object.
export function legal(path) {
  return typeof path === 'string' && path.length <= 256 && !/[\\\0]/.test(path) &&
    path.split('/').every(p => p && p !== '.' && p !== '..');
}

export function projectFiles(doc) {
  const raw = doc.getMap('files');
  const paths = new Map();
  // Resolve concurrent naming collisions deterministically without losing content.
  for (const key of [...raw.keys()].sort()) {
    const text = raw.get(key);
    const alias = text?.getAttribute?.('kilnPath');
    let path = legal(alias) ? alias : key;
    if (!legal(path)) continue;
    for (let i = 1; paths.has(path); i++) path = 'recovered-' + i + '-' + key.slice(-220).replaceAll('/', '_');
    paths.set(path, key);
  }
  const view = new Map([...paths].map(([path, key]) => [path, raw.get(key)]));
  view.set = (path, text) => {
    if (!legal(path)) throw new Error('Invalid path');
    let key = paths.get(path) ?? path;
    if (!paths.has(path) && raw.has(key)) key = 'kiln-' + crypto.randomUUID();
    doc.transact(() => {
      raw.set(key, text);
      if (key !== path) text.setAttribute('kilnPath', path);
    });
    paths.set(path, key);
    return Map.prototype.set.call(view, path, text);
  };
  view.delete = path => {
    if (!paths.has(path)) return false;
    raw.delete(paths.get(path));
    paths.delete(path);
    return Map.prototype.delete.call(view, path);
  };
  return view;
}

// Calls fn(paths) after each transaction that changed files: the paths whose text, existence or name changed, or null when
// that can't be told (names changed before anything was known). active() false stops the work while nobody listens.
export function watchProjectFiles(doc, fn, active = () => true) {
  const raw = doc.getMap('files');
  let known = null; // Y.Text -> path, as projectFiles names them
  const snapshot = () => new Map([...projectFiles(doc)].map(([path, text]) => [text, path]));
  const handler = (events) => {
    if (!active()) { known = null; return; }
    const changed = new Set();
    const renamed = events.some((e) => e.target === raw || e.keysChanged.size); // added, deleted or renamed files
    if (!known || renamed) {
      const before = known;
      known = snapshot(); // after the change: the same naming as before it when only texts changed
      if (!before && renamed) return fn(null);
      if (before) for (const [text, path] of known) if (before.get(text) !== path) changed.add(path);
      if (before) for (const [text, path] of before) if (known.get(text) !== path) changed.add(path);
    }
    for (const e of events) {
      if (e.target === raw) continue;
      const path = known.get(raw.get(e.path[0]));
      if (path === undefined) { known = null; return fn(null); }
      changed.add(path);
    }
    if (changed.size) fn([...changed]);
  };
  raw.observeDeep(handler);
  return () => raw.unobserveDeep(handler);
}
