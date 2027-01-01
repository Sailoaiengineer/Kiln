// "Open with Kiln" / `kiln <file[:line]>`: with VS Code's editor in use, opening another project reloads the page
// (src/vscode/workbench.js attachProject), which would drop the file still waiting to open. The request is kept in
// sessionStorage until it is done, and boot() picks it up again after the reload.
const KEY = 'kiln.openAfterReload';
const MAX_AGE = 2 * 60 * 1000;

export function keepOpen(storage, { projectId, file, line }, now = Date.now()) {
  try { storage?.setItem(KEY, JSON.stringify({ projectId, file, line: line ?? null, at: now })); } catch { /* not kept */ }
}
export function dropOpen(storage) {
  try { storage?.removeItem(KEY); } catch { /* nothing kept */ }
}
// The kept request for this project, once (it is removed), or null. An old or unreadable one is dropped.
export function takeOpen(storage, projectId, now = Date.now()) {
  let req = null;
  try { req = JSON.parse(storage?.getItem(KEY) ?? 'null'); } catch { req = null; }
  if (!req) return null;
  dropOpen(storage);
  if (req.projectId !== projectId || typeof req.file !== 'string' || !req.file || !(now - req.at < MAX_AGE)) return null;
  return { file: req.file, line: req.line ?? null };
}
