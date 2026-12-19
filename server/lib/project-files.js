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
