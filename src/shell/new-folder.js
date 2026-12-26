// Kiln stores files only. A folder exists when at least one file path starts with that folder name.
export function nextUntitledPath(existing, dir = '') {
  const prefix = dir ? `${String(dir).replace(/\/+$/, '')}/` : '';
  let n = 1;
  while (existing.has(`${prefix}Untitled-${n}`)) n += 1;
  return `${prefix}Untitled-${n}`;
}

export function folderExists(existing, folder) {
  for (const path of existing) if (path === folder || path.startsWith(`${folder}/`)) return true;
  return false;
}

export function parentDirs(path) {
  const parts = String(path).split('/').filter(Boolean);
  const dirs = [];
  for (let i = 1; i < parts.length; i++) dirs.push(parts.slice(0, i).join('/'));
  return dirs;
}

// New File target: a selected folder, the folder of a selected file, or the project root.
export function newFileDir({ selected = null, active = null } = {}) {
  const sel = selected || (active ? { kind: 'file', path: active } : null);
  if (!sel?.path) return '';
  if (sel.kind === 'dir') return sel.path;
  const i = sel.path.lastIndexOf('/');
  return i < 0 ? '' : sel.path.slice(0, i);
}
