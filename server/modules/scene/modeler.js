// `import from modeler (project) (object)`: a saved model in another project's asset library, by name. Reel compiles it to
// src "modeler/<encoded project>/<encoded object or _>", which the preview serves under its capability (see run/preview.js).
import { HttpError } from '../../lib/http.js';

const norm = (s) => s.normalize('NFC');

// { project, object } from a modeler src, or null. Object is null for "_" (the project's only model).
export function parseModelerSrc(src) {
  const m = /^modeler\/([^/]+)\/([^/]+)$/.exec(src);
  if (!m) return null;
  try {
    const object = decodeURIComponent(m[2]);
    return { project: decodeURIComponent(m[1]), object: object === '_' ? null : object };
  } catch {
    return null; // a bad percent escape is not an import
  }
}

export const modelerSrc = (project, object) => `modeler/${encodeURIComponent(project)}/${object == null ? '_' : encodeURIComponent(object)}`;

// The modeler srcs a compiled page uses, in document order: data-src of a 3D asset node, src of a <model> outside a scene.
export const modelerImportsIn = (html) => [...String(html).matchAll(/\s(?:data-)?src="(modeler\/[^"]*)"/g)].map((m) => m[1]);

// Finds the project and asset an import means, for the user. Throws HttpError with a message that names the choices.
// Projects: the user's memberships now, by name (case-insensitive); the current project wins when it matches.
// Objects: the project's library by exact name (.glb may be left out), or the only one for "_".
export function resolveModeler(db, { userId, currentProjectId, project, object }) {
  const want = norm(project).toLowerCase();
  const mine = db.prepare('SELECT p.id, p.name FROM projects p JOIN members m ON m.project_id = p.id WHERE m.user_id = ?').all(userId)
    .filter((p) => norm(p.name).toLowerCase() === want);
  const here = mine.find((p) => p.id === currentProjectId);
  const hit = here ?? mine[0];
  if (!hit) throw new HttpError(404, `No project named "${project}" that you can open`);
  if (!here && mine.length > 1) {
    throw new HttpError(409, `${mine.length} projects you can open are named "${project}" (${mine.map((p) => p.name).join(', ')}). Rename one so the import is unambiguous.`);
  }
  const assets = db.prepare('SELECT id, name FROM assets WHERE project_id = ? ORDER BY created_at, rowid').all(hit.id);
  const names = assets.map((a) => a.name).join(', ') || 'none yet';
  if (object === null) {
    if (assets.length === 1) return { projectId: hit.id, asset: assets[0] };
    throw new HttpError(404, `"${hit.name}" has ${assets.length} saved models (${names}); name one in the import: import from modeler (${hit.name}) (name)`);
  }
  const exact = assets.filter((a) => norm(a.name) === norm(object));
  const found = exact.length ? exact : assets.filter((a) => norm(a.name) === `${norm(object)}.glb`); // an uploaded file keeps its .glb
  if (found.length === 1) return { projectId: hit.id, asset: found[0] };
  if (found.length > 1) throw new HttpError(409, `"${hit.name}" has ${found.length} saved models named "${object}"; rename one in the asset library`);
  throw new HttpError(404, `"${hit.name}" has no saved model named "${object}" (saved: ${names})`);
}
