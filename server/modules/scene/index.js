// Module: scene. Asset library (GLB files per project) plus the scene snapshot/import over the `scene:<projectId>` Yjs doc.
// Contract: export default { name, migrations: [{id:'scene-001', sql}], init(ctx), close?(ctx) }.
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as Y from 'yjs';
import { newId, requireRole, rank, sha256 } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { HttpError } from '../../lib/http.js';

const MAX_ASSET = 20 * 1024 * 1024;
const PROJECT_QUOTA = 200 * 1024 * 1024;
const MAX_OBJECTS = 2000;
const CHUNK_JSON = 0x4e4f534a; // 'JSON' little-endian
const TYPES = ['cube', 'sphere', 'cylinder', 'cone', 'plane', 'torus', 'glb'];
const PRESETS = ['Standard', 'Metal', 'Glass', 'Matte'];
const KEYS = ['type', 'name', 'position', 'rotation', 'scale', 'color', 'preset', 'roughness', 'metalness', 'opacity', 'transmission', 'assetId', 'order'];
const ASSET_SQL = `SELECT a.id, a.project_id, a.uploaded_by, a.name, a.size, a.created_at, a.sha256, u.name AS uploader_name
  FROM assets a JOIN users u ON u.id = a.uploaded_by`;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const in01 = (v) => isNum(v) && v >= 0 && v <= 1;
const vec3 = (v, nonZero = false) => Array.isArray(v) && v.length === 3
  && v.every((c) => isNum(c) && Math.abs(c) <= 10000 && (!nonZero || c !== 0));

// Error message for an invalid scene object, or null when valid. Clients reuse it; the server also runs it on import.
export function validateSceneObject(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'must be an object';
  const extra = Object.keys(o).find((k) => !KEYS.includes(k));
  if (extra) return `unknown key ${extra}`;
  if (!TYPES.includes(o.type)) return `type must be one of ${TYPES.join(', ')}`;
  if (typeof o.name !== 'string' || o.name.length > 80) return 'name must be a string of at most 80 characters';
  if (!vec3(o.position)) return 'position must be 3 finite numbers within +-10000';
  if (!vec3(o.rotation)) return 'rotation must be 3 finite numbers within +-10000';
  if (!vec3(o.scale, true)) return 'scale must be 3 non-zero numbers within +-10000';
  if (typeof o.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(o.color)) return 'color must be #RRGGBB';
  if (!PRESETS.includes(o.preset)) return `preset must be one of ${PRESETS.join(', ')}`;
  for (const k of ['roughness', 'metalness', 'opacity', 'transmission']) if (!in01(o[k])) return `${k} must be a number from 0 to 1`;
  if (!isNum(o.order)) return 'order must be a finite number';
  if (o.type === 'glb') {
    if (typeof o.assetId !== 'string' || !/^[\w-]{1,64}$/.test(o.assetId)) return 'glb objects need an assetId';
  } else if (o.assetId !== undefined) return 'assetId is only allowed on glb objects';
  return null;
}

// Structural check of a binary glTF 2.0 container: header, exact length, first chunk JSON with asset.version 2.0.
function isGlb(buf) {
  if (buf.length < 20 || buf.toString('latin1', 0, 4) !== 'glTF') return false;
  if (buf.readUInt32LE(4) !== 2 || buf.readUInt32LE(8) !== buf.length) return false;
  const len = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== CHUNK_JSON || len % 4 !== 0 || 20 + len > buf.length) return false;
  try { return JSON.parse(buf.toString('utf8', 20, 20 + len))?.asset?.version === '2.0'; } catch { return false; }
}

// Display name: path separators and control characters removed.
const cleanName = (v) => (typeof v === 'string' ? v : '').replace(/[\x00-\x1f\x7f/\\]/g, '').trim();
// Content-Disposition filename must stay ASCII and quote-safe.
const asciiName = (n) => n.replace(/[^\x20-\x7e]|["\\;]/g, '_');

const toAsset = (r) => ({
  id: r.id, projectId: r.project_id, name: r.name, size: r.size, sha256: r.sha256,
  uploadedBy: r.uploaded_by, uploaderName: r.uploader_name, createdAt: r.created_at,
});

// Plain snapshot of the scene map: schema keys only, sorted by order.
function sceneObjects(doc) {
  const out = [];
  for (const [id, y] of doc.getMap('objects')) {
    if (!(y instanceof Y.Map)) continue;
    const o = { id };
    for (const k of KEYS) if (y.has(k)) o[k] = y.get(k);
    out.push(o);
  }
  return out.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}

export default {
  name: 'scene',
  migrations: [{
    id: 'scene-001',
    sql: `CREATE TABLE assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploaded_by TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      sha256 TEXT NOT NULL
    );
    CREATE INDEX assets_project ON assets (project_id, created_at);`,
  }],

  async init(ctx) {
    const { db, router, config } = ctx;
    const dir = join(config.dataDir, 'assets');
    const fileOf = (id) => join(dir, id + '.glb');
    await mkdir(dir, { recursive: true });
    ctx.services.scene = { validateSceneObject, assetFile: fileOf };
    // Deleting a project cascades its asset rows; its files go here. Only its own: another project may be uploading right now.
    ctx.services.projects?.onProjectDeleted?.((pid, assetIds) => {
      for (const id of assetIds) rm(fileOf(id), { force: true }).catch((e) => ctx.log('error', e));
    });

    // Loads an asset the user may see; 404 for unknown ids and for non-members.
    const assetFor = (assetId, userId) => {
      const row = db.prepare(`${ASSET_SQL} WHERE a.id = ?`).get(assetId);
      if (!row) throw new HttpError(404, 'Asset not found');
      requireRole(db, row.project_id, userId);
      return row;
    };
    // Uploader (while still an Editor) or Admin+ may rename or delete. Viewers are read-only everywhere.
    const canManage = (a, userId) => {
      const role = requireRole(db, a.project_id, userId);
      if (rank(role) < rank('Admin') && (a.uploaded_by !== userId || rank(role) < rank('Editor'))) {
        throw new HttpError(403, 'Requires the uploader or an Admin role');
      }
    };
    const reload = (id) => toAsset(db.prepare(`${ASSET_SQL} WHERE a.id = ?`).get(id));

    // ?replace=1 (the modeler's Run): the newest asset with this name is replaced by the upload, and the older ones with the
    // same name are removed. Scene objects that used them point at the new file.
    router.post('/api/projects/:id/assets', async ({ params, query, body, user }) => {
      requireRole(db, params.id, user.id, 'Editor');
      if (!isGlb(body)) throw new HttpError(400, 'Not a binary glTF 2.0 (.glb) file');
      const name = cleanName(query.name) || 'model.glb';
      if (name.length > 80) throw new HttpError(400, 'name must be 1-80 characters');
      const id = newId('a_'); // never derived from user input: it becomes the file name
      await writeFile(fileOf(id), body);
      let replaced = [];
      try {
        const asset = tx(db, () => {
          const old = query.replace === '1' ? db.prepare('SELECT id, size FROM assets WHERE project_id = ? AND name = ?').all(params.id, name) : [];
          const used = db.prepare('SELECT COALESCE(SUM(size), 0) AS used FROM assets WHERE project_id = ?').get(params.id).used
            - old.reduce((n, a) => n + a.size, 0);
          if (used + body.length > PROJECT_QUOTA) throw new HttpError(413, 'Project asset quota (200 MB) exceeded');
          for (const a of old) db.prepare('DELETE FROM assets WHERE id = ?').run(a.id);
          db.prepare('INSERT INTO assets (id, project_id, name, size, uploaded_by, created_at, sha256) VALUES (?,?,?,?,?,?,?)')
            .run(id, params.id, name, body.length, user.id, Date.now(), sha256(body));
          replaced = old.map((a) => a.id);
          return reload(id);
        });
        if (replaced.length && ctx.services.sync) {
          const doc = await ctx.services.sync.getDoc('scene:' + params.id);
          const objects = doc.getMap('objects');
          doc.transact(() => {
            for (const [, y] of objects) if (y instanceof Y.Map && replaced.includes(y.get('assetId'))) y.set('assetId', id);
          });
        }
        await Promise.all(replaced.map((old) => rm(fileOf(old), { force: true })));
        return asset;
      } catch (e) {
        await rm(fileOf(id), { force: true });
        throw e;
      }
    }, { raw: true, limit: MAX_ASSET, check: ({ params, user }) => requireRole(db, params.id, user.id, 'Editor') });

    router.get('/api/projects/:id/assets', ({ params, user }) => {
      requireRole(db, params.id, user.id);
      return db.prepare(`${ASSET_SQL} WHERE a.project_id = ? ORDER BY a.created_at DESC, a.rowid DESC`)
        .all(params.id).map(toAsset);
    });

    router.get('/api/assets/:assetId/file', async ({ params, user, res }) => {
      const a = assetFor(params.assetId, user.id);
      const st = await stat(fileOf(a.id)).catch(() => { throw new HttpError(404, 'Asset file missing'); });
      res.writeHead(200, {
        'content-type': 'model/gltf-binary',
        'content-length': st.size,
        'content-disposition': `attachment; filename="${asciiName(a.name)}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=3600',
      });
      await pipeline(createReadStream(fileOf(a.id)), res);
    });

    router.patch('/api/assets/:assetId', ({ params, body, user }) => {
      const a = assetFor(params.assetId, user.id);
      canManage(a, user.id);
      const name = typeof body.name === 'string' ? cleanName(body.name) : '';
      if (!name || name.length > 80) throw new HttpError(400, 'name must be 1-80 characters');
      db.prepare('UPDATE assets SET name = ? WHERE id = ?').run(name, a.id);
      return reload(a.id);
    });

    // Scene objects that point at a deleted GLB go in the same Yjs transaction. No sync service means no scene to clean.
    const removeSceneRefs = async (projectId, assetId) => {
      if (!ctx.services.sync) return;
      const doc = await ctx.services.sync.getDoc('scene:' + projectId);
      const objects = doc.getMap('objects');
      doc.transact(() => {
        for (const [key, y] of objects) if (y instanceof Y.Map && y.get('assetId') === assetId) objects.delete(key);
      });
    };

    router.delete('/api/assets/:assetId', async ({ params, user }) => {
      const a = assetFor(params.assetId, user.id);
      canManage(a, user.id);
      await removeSceneRefs(a.project_id, a.id);
      db.prepare('DELETE FROM assets WHERE id = ?').run(a.id);
      await rm(fileOf(a.id), { force: true });
      return { ok: true };
    });

    router.get('/api/projects/:id/scene', async ({ params, user }) => {
      requireRole(db, params.id, user.id);
      const doc = await ctx.services.sync.getDoc('scene:' + params.id);
      return { objects: sceneObjects(doc) };
    });

    // Replaces the whole scene with the given objects in one transaction (idempotent, so a v1 migration can be re-run).
    router.post('/api/projects/:id/scene/import', async ({ params, body, user }) => {
      requireRole(db, params.id, user.id, 'Editor');
      const list = body.objects;
      if (!Array.isArray(list) || list.length > MAX_OBJECTS) throw new HttpError(400, `objects must be an array of at most ${MAX_OBJECTS}`);
      for (let i = 0; i < list.length; i++) {
        const err = validateSceneObject(list[i]);
        if (err) throw new HttpError(400, `objects[${i}]: ${err}`);
      }
      for (const assetId of new Set(list.filter((o) => o.type === 'glb').map((o) => o.assetId))) {
        if (!db.prepare('SELECT 1 FROM assets WHERE id = ? AND project_id = ?').get(assetId, params.id)) {
          throw new HttpError(400, `assetId ${assetId} is not an asset of this project`);
        }
      }
      const doc = await ctx.services.sync.getDoc('scene:' + params.id);
      doc.transact(() => {
        const objects = doc.getMap('objects');
        for (const key of [...objects.keys()]) objects.delete(key);
        for (const o of list) {
          const y = new Y.Map();
          for (const k of KEYS) if (o[k] !== undefined) y.set(k, o[k]);
          objects.set(newId('o_'), y);
        }
      });
      return { imported: list.length };
    });
  },
};
