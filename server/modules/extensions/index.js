// Kiln Extensions module: built-in catalog + Admin-gated custom sandboxed extensions.
// Security invariants:
// - Custom extensions require Admin+ to install/update/uninstall in a project.
// - Strict manifest & permission allowlist; custom IDs cannot spoof `kiln.*`.
// - All extension bundles are served with a locked CSP (`connect-src 'none'`).
// - `files:write` enforces `legal()` + `editPathError()` + size caps and records Version History snapshots.

import { HttpError } from '../../lib/http.js';
import { requireRole } from '../../lib/access.js';
import { legal } from '../../lib/project-files.js';
import { editPathError } from '../ai/edits.js';
import {
  ALLOWED_PERMISSIONS,
  BUILTIN_BY_ID,
  BUILTIN_EXTENSIONS,
  EXTENSION_CSP,
} from './catalog.js';

const MAX_CODE_BYTES = 256 * 1024;
const MAX_META_BYTES = 16 * 1024; // 16 KB cap for config/contributes JSON // 256 KB per custom extension
const MAX_CUSTOM_PER_PROJECT = 30;
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB single file write cap
const MAX_PROJECT_FILES = 2000;
const MAX_PROJECT_BYTES = 50 * 1024 * 1024;
const EXT_ID_RX = /^[a-z0-9][a-z0-9._-]{1,63}$/;

const migration = {
  id: 'ext-001',
  sql: `
      CREATE TABLE IF NOT EXISTS project_extensions (
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ext_id      TEXT NOT NULL,
        enabled     INTEGER NOT NULL DEFAULT 1,
        config_json TEXT NOT NULL DEFAULT '{}',
        installed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        installed_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, ext_id)
      );

      CREATE TABLE IF NOT EXISTS custom_extensions (
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ext_id           TEXT NOT NULL,
        name             TEXT NOT NULL,
        version          TEXT NOT NULL,
        author           TEXT NOT NULL DEFAULT '',
        icon             TEXT NOT NULL DEFAULT 'puzzle',
        category         TEXT NOT NULL DEFAULT 'Custom',
        description      TEXT NOT NULL DEFAULT '',
        permissions_json TEXT NOT NULL DEFAULT '[]',
        contributes_json TEXT NOT NULL DEFAULT '{}',
        code             TEXT NOT NULL,
        size_bytes       INTEGER NOT NULL,
        created_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL,
        PRIMARY KEY (project_id, ext_id)
      );
  `,
};

function validatePermissions(raw) {
  if (!Array.isArray(raw)) throw new HttpError(400, 'permissions must be an array');
  const out = [];
  for (const p of raw) {
    if (typeof p !== 'string' || !ALLOWED_PERMISSIONS.has(p)) {
      throw new HttpError(400, `Unsupported extension permission: ${String(p)}`);
    }
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

function validateCustomManifest(body) {
  const id = typeof body?.id === 'string' ? body.id.trim() : '';
  if (!EXT_ID_RX.test(id)) throw new HttpError(400, 'Extension id must be 2–64 lowercase letters, digits, dots, underscores, or hyphens');
  if (id.startsWith('kiln.')) throw new HttpError(400, 'Custom extension ids cannot use the reserved kiln.* namespace');
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) throw new HttpError(400, 'Extension name must be 1–80 characters');
  const version = typeof body?.version === 'string' ? body.version.trim() : '0.1.0';
  if (!version || version.length > 24) throw new HttpError(400, 'Extension version must be 1–24 characters');
  const description = typeof body?.description === 'string' ? body.description.trim().slice(0, 300) : '';
  const author = typeof body?.author === 'string' ? body.author.trim().slice(0, 80) : '';
  const icon = typeof body?.icon === 'string' && /^[a-z0-9-]{1,32}$/.test(body.icon.trim()) ? body.icon.trim() : 'puzzle';
  const category = typeof body?.category === 'string' && body.category.trim() ? body.category.trim().slice(0, 32) : 'Custom';
  const permissions = validatePermissions(body?.permissions ?? []);
  const contributes = body?.contributes && typeof body.contributes === 'object' && !Array.isArray(body.contributes) ? body.contributes : {};
  if (Buffer.byteLength(JSON.stringify(contributes), 'utf8') > MAX_META_BYTES) throw new HttpError(400, 'Extension contributes metadata exceeds 16 KB limit');
  const code = typeof body?.code === 'string' ? body.code : '';
  const sizeBytes = Buffer.byteLength(code, 'utf8');
  if (!sizeBytes) throw new HttpError(400, 'Extension code cannot be empty');
  if (sizeBytes > MAX_CODE_BYTES) throw new HttpError(400, `Extension code exceeds ${MAX_CODE_BYTES / 1024} KB limit`);
  return { id, name, version, description, author, icon, category, permissions, contributes, code, sizeBytes };
}

function catalogSummary(ext) {
  return {
    id: ext.id,
    name: ext.name,
    version: ext.version,
    author: ext.author,
    icon: ext.icon,
    category: ext.category,
    description: ext.description,
    permissions: ext.permissions,
    contributes: ext.contributes,
    builtin: true,
    native: !!ext.native,
    defaultInstalled: !!ext.defaultInstalled,
    defaultEnabled: !!ext.defaultEnabled,
    csp: EXTENSION_CSP,
  };
}

export default {
  name: 'extensions',
  migrations: [migration],
  init(ctx) {
    const { db, router, hub } = ctx;

    const broadcast = (projectId, action, extId) => {
      hub.publish(`project:${projectId}`, { t: 'extensions.changed', action, extId });
    };

    const getProjectExtensionState = (projectId) => {
      const rows = db.prepare('SELECT * FROM project_extensions WHERE project_id = ?').all(projectId);
      const stateById = new Map(rows.map((r) => [r.ext_id, r]));
      const customRows = db.prepare('SELECT * FROM custom_extensions WHERE project_id = ? ORDER BY name ASC').all(projectId);

      const list = BUILTIN_EXTENSIONS.map((b) => {
        const st = stateById.get(b.id);
        const installed = st ? true : !!b.defaultInstalled;
        const enabled = st ? !!st.enabled : !!b.defaultEnabled;
        return {
          ...catalogSummary(b),
          installed,
          enabled,
          config: st ? JSON.parse(st.config_json || '{}') : {},
        };
      });

      for (const c of customRows) {
        const st = stateById.get(c.ext_id);
        list.push({
          id: c.ext_id,
          name: c.name,
          version: c.version,
          author: c.author,
          icon: c.icon,
          category: c.category,
          description: c.description,
          permissions: JSON.parse(c.permissions_json || '[]'),
          contributes: JSON.parse(c.contributes_json || '{}'),
          builtin: false,
          native: false,
          installed: true,
          enabled: st ? !!st.enabled : true,
          config: st ? JSON.parse(st.config_json || '{}') : {},
          sizeBytes: c.size_bytes,
          csp: EXTENSION_CSP,
        });
      }
      return list;
    };

    // Public-to-authed catalog listing (with optional ?q= search)
    router.get('/api/extensions/catalog', ({ query, user }) => {
      if (!user) throw new HttpError(401, 'Sign in required');
      const q = typeof query?.q === 'string' ? query.q.trim().toLowerCase() : '';
      const items = BUILTIN_EXTENSIONS
        .filter((e) => !q || `${e.name} ${e.id} ${e.description} ${e.category}`.toLowerCase().includes(q))
        .map(catalogSummary);
      return { extensions: items, allowedPermissions: [...ALLOWED_PERMISSIONS], csp: EXTENSION_CSP };
    });

    // Project extensions list (built-in + custom, with installed/enabled state)
    router.get('/api/projects/:projectId/extensions', ({ params, user }) => {
      requireRole(db, params.projectId, user.id, 'Viewer');
      return { extensions: getProjectExtensionState(params.projectId), csp: EXTENSION_CSP };
    });

    // Fetch sandboxed code bundle for an installed extension
    router.get('/api/projects/:projectId/extensions/:extId/bundle', ({ params, user }) => {
      requireRole(db, params.projectId, user.id, 'Viewer');
      const builtin = BUILTIN_BY_ID.get(params.extId);
      if (builtin) {
        return {
          id: builtin.id,
          version: builtin.version,
          permissions: builtin.permissions,
          native: !!builtin.native,
          code: builtin.code,
          csp: EXTENSION_CSP,
        };
      }
      const custom = db.prepare('SELECT * FROM custom_extensions WHERE project_id = ? AND ext_id = ?')
        .get(params.projectId, params.extId);
      if (!custom) throw new HttpError(404, 'Extension not found');
      return {
        id: custom.ext_id,
        version: custom.version,
        permissions: JSON.parse(custom.permissions_json || '[]'),
        native: false,
        code: custom.code,
        csp: EXTENSION_CSP,
      };
    });

    // Install a built-in extension (Editor+) OR upload/install a custom extension (Admin+ only)
    router.post('/api/projects/:projectId/extensions/install', ({ params, body, user }) => {
      const pid = params.projectId;
      const now = Date.now();
      const builtin = typeof body?.id === 'string' ? BUILTIN_BY_ID.get(body.id.trim()) : null;

      if (builtin && !body?.code) {
        requireRole(db, pid, user.id, 'Editor');
        db.prepare(`
          INSERT INTO project_extensions (project_id, ext_id, enabled, config_json, installed_by, installed_at)
          VALUES (?, ?, 1, '{}', ?, ?)
          ON CONFLICT(project_id, ext_id) DO UPDATE SET enabled = 1
        `).run(pid, builtin.id, user.id, now);
        broadcast(pid, 'installed', builtin.id);
        return { ok: true, id: builtin.id, builtin: true };
      }

      // Custom extension upload: strictly Admin+
      requireRole(db, pid, user.id, 'Admin');
      const m = validateCustomManifest(body);
      const existing = db.prepare('SELECT ext_id FROM custom_extensions WHERE project_id = ? AND ext_id = ?').get(pid, m.id);
      if (!existing) {
        const count = db.prepare('SELECT COUNT(*) AS n FROM custom_extensions WHERE project_id = ?').get(pid).n;
        if (count >= MAX_CUSTOM_PER_PROJECT) {
          throw new HttpError(400, `Project limit of ${MAX_CUSTOM_PER_PROJECT} custom extensions reached`);
        }
      }
      db.prepare(`
        INSERT INTO custom_extensions
          (project_id, ext_id, name, version, author, icon, category, description, permissions_json, contributes_json, code, size_bytes, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, ext_id) DO UPDATE SET
          name = excluded.name, version = excluded.version, author = excluded.author,
          icon = excluded.icon, category = excluded.category, description = excluded.description,
          permissions_json = excluded.permissions_json, contributes_json = excluded.contributes_json,
          code = excluded.code, size_bytes = excluded.size_bytes, updated_at = excluded.updated_at
      `).run(
        pid, m.id, m.name, m.version, m.author || user.name, m.icon, m.category, m.description,
        JSON.stringify(m.permissions), JSON.stringify(m.contributes), m.code, m.sizeBytes, user.id, now, now,
      );
      db.prepare(`
        INSERT INTO project_extensions (project_id, ext_id, enabled, config_json, installed_by, installed_at)
        VALUES (?, ?, 1, '{}', ?, ?)
        ON CONFLICT(project_id, ext_id) DO UPDATE SET enabled = 1
      `).run(pid, m.id, user.id, now);
      broadcast(pid, 'installed', m.id);
      return { ok: true, id: m.id, builtin: false, csp: EXTENSION_CSP };
    });

    // Enable/disable or configure an installed extension
    router.patch('/api/projects/:projectId/extensions/:extId', ({ params, body, user }) => {
      const pid = params.projectId;
      const extId = params.extId;
      const isBuiltin = BUILTIN_BY_ID.has(extId);
      const custom = isBuiltin ? null : db.prepare('SELECT ext_id FROM custom_extensions WHERE project_id = ? AND ext_id = ?').get(pid, extId);
      if (!isBuiltin && !custom) throw new HttpError(404, 'Extension not found');

      // Admin+ required for custom extensions; Editor+ for built-in
      requireRole(db, pid, user.id, isBuiltin ? 'Editor' : 'Admin');

      const cur = db.prepare('SELECT * FROM project_extensions WHERE project_id = ? AND ext_id = ?').get(pid, extId);
      if (!cur && !BUILTIN_BY_ID.get(extId)?.defaultInstalled) throw new HttpError(409, 'Install the extension first');
      const enabled = typeof body?.enabled === 'boolean' ? (body.enabled ? 1 : 0) : (cur ? cur.enabled : 1);
      const config = body?.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? JSON.stringify(body.config)
        : (cur ? cur.config_json : '{}');
      if (Buffer.byteLength(config, 'utf8') > MAX_META_BYTES) throw new HttpError(400, 'Extension config exceeds 16 KB limit');

      db.prepare(`
        INSERT INTO project_extensions (project_id, ext_id, enabled, config_json, installed_by, installed_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, ext_id) DO UPDATE SET enabled = excluded.enabled, config_json = excluded.config_json
      `).run(pid, extId, enabled, config, user.id, Date.now());
      broadcast(pid, 'updated', extId);
      return { ok: true, id: extId, enabled: !!enabled, config: JSON.parse(config) };
    });

    // Uninstall an extension
    router.delete('/api/projects/:projectId/extensions/:extId', ({ params, user }) => {
      const pid = params.projectId;
      const extId = params.extId;
      const isBuiltin = BUILTIN_BY_ID.has(extId);
      const custom = isBuiltin ? null : db.prepare('SELECT ext_id FROM custom_extensions WHERE project_id = ? AND ext_id = ?').get(pid, extId);
      if (!isBuiltin && !custom) throw new HttpError(404, 'Extension not found');
      if (extId === 'kiln.ai') throw new HttpError(400, 'Kiln AI is a core extension and can only be disabled, not uninstalled');

      requireRole(db, pid, user.id, isBuiltin ? 'Editor' : 'Admin');
      db.prepare('DELETE FROM project_extensions WHERE project_id = ? AND ext_id = ?').run(pid, extId);
      if (custom) {
        db.prepare('DELETE FROM custom_extensions WHERE project_id = ? AND ext_id = ?').run(pid, extId);
      }
      broadcast(pid, 'uninstalled', extId);
      return { ok: true, id: extId };
    });

    // Validated file write endpoint for extensions with `files:write` permission
    router.post('/api/projects/:projectId/extensions/:extId/write', async ({ params, body, user }) => {
      const pid = params.projectId;
      const extId = params.extId;
      requireRole(db, pid, user.id, 'Editor');

      const all = getProjectExtensionState(pid);
      const ext = all.find((e) => e.id === extId);
      if (!ext || !ext.installed || !ext.enabled) {
        throw new HttpError(403, 'Extension is not installed and enabled in this project');
      }
      if (!ext.permissions.includes('files:write')) {
        throw new HttpError(403, 'Extension does not have files:write permission');
      }

      const path = typeof body?.path === 'string' ? body.path : '';
      const content = typeof body?.content === 'string' ? body.content : null;
      if (content === null) throw new HttpError(400, 'content must be a string');
      if (editPathError(path) || !legal(path)) throw new HttpError(400, 'Invalid file path');
      const newBytes = Buffer.byteLength(content, 'utf8');
      if (newBytes > MAX_FILE_BYTES) throw new HttpError(400, 'File exceeds size limit');

      const filesMap = await ctx.services.sync.getProjectFiles(pid);
      const existed = filesMap.has(path);
      if (!existed) {
        const prefix = path + '/';
        if ([...filesMap.keys()].some((k) => k.startsWith(prefix) || path.startsWith(k + '/'))) {
          throw new HttpError(409, 'Path conflicts with an existing file or folder');
        }
        if (filesMap.size + 1 > MAX_PROJECT_FILES) throw new HttpError(400, 'Project file limit exceeded');
      }
      let totalBytes = 0;
      for (const v of filesMap.values()) totalBytes += Buffer.byteLength(v, 'utf8');
      const oldBytes = existed ? Buffer.byteLength(filesMap.get(path), 'utf8') : 0;
      if (totalBytes - oldBytes + newBytes > MAX_PROJECT_BYTES) throw new HttpError(400, 'Project size limit exceeded');

      // Re-verify Editor role before write & tag Version History snapshot with extension ID
      requireRole(db, pid, user.id, 'Editor');
      const authorTag = [{ id: user.id, name: `${user.name} (ext:${extId})` }];
      let beforeVersionId = null;
      if (existed && ctx.services.history) {
        beforeVersionId = ctx.services.history.snapshot(pid, path, filesMap.get(path), authorTag, 'edit');
      }
      await ctx.services.sync.writeFile(pid, path, content);
      let afterVersionId = null;
      if (ctx.services.history) {
        afterVersionId = ctx.services.history.snapshot(pid, path, content, authorTag, 'edit');
      }
      return { ok: true, path, beforeVersionId, afterVersionId };
    });
  },
};
