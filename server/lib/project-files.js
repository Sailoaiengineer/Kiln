// Keep the original map entry alive across renames. Y.Text operations from
// peers that still know the old path then merge into the same shared object.
export function legal(path) {
  return typeof path === 'string' && path.length <= 256 && !/[\\\0]/.test(path) &&
    path.split('/').every(p => p && p !== '.' && p !== '..');
}

// Not crypto.randomUUID: browsers offer it only on https and localhost.
const newKey = (doc) => `kiln-${doc.clientID}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function projectFiles(doc) {
  const raw = doc.getMap('files');
  const paths = new Map();
  // Resolve concurrent naming collisions deterministically without losing content.
  for (const key of [...raw.keys()].sort()) {
    const text = raw.get(key);
    const alias = text?.getAttribute?.('kilnPath');
    let path = legal(alias) ? alias : key;
    if (!legal(path)) continue;
    for (let i = 1; paths.has(path); i++) path = 'recovered-' + i + '-' + (legal(alias) ? alias : key).slice(-220).replaceAll('/', '_');
    paths.set(path, key);
  }
  const view = new Map([...paths].map(([path, key]) => [path, raw.get(key)]));
  // unique: for files people create by hand. Two of them picking the same name at once must not share a key, or one text is lost.
  view.set = (path, text, unique = false) => {
    if (!legal(path)) throw new Error('Invalid path');
    const key = paths.get(path) ?? (unique || raw.has(path) ? newKey(doc) : path);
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

// The single span that turns `a` into `b`: { start, del, ins }. Applying it keeps text outside the span (and collaborators' cursors) intact.
export function changeSpan(a, b) {
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a[start] === b[start]) start++;
  if (start && /[\uD800-\uDBFF]/.test(a[start - 1])) start--; // never split a surrogate pair: Yjs would store U+FFFD
  let end = 0;
  while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  if (end && /[\uDC00-\uDFFF]/.test(a[a.length - end])) end--;
  return { start, del: a.length - start - end, ins: b.slice(start, b.length - end) };
}
