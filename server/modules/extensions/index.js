// Extensions: VS Code extensions from Open VSX (or an uploaded .vsix), installed per person, like in VS Code.
// Kiln keeps only what it can run in the browser: colour themes, snippets, languages, TextMate grammars and
// web extensions (package.json "browser"). The client applies them; web extension code runs in a sandboxed worker.
import { HttpError } from '../../lib/http.js';
import { readVsix, describe, VsixError } from './vsix.js';

const MAX_VSIX = 60 * 1024 * 1024;
const MAX_PER_USER = 100;
const ID_RX = /^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}$/;
const VERSION_RX = /^[0-9A-Za-z.+-]{1,40}$/;
const TYPES = { json: 'application/json', js: 'text/javascript', png: 'image/png', svg: 'image/svg+xml', plist: 'application/xml', tmlanguage: 'application/xml' };

const migration = {
  id: 'ext-002-vsix',
  sql: `
    CREATE TABLE IF NOT EXISTS ext_packages (
      key          TEXT PRIMARY KEY,          -- publisher.name@version
      ext_id       TEXT NOT NULL,
      version      TEXT NOT NULL,
      display_name TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      publisher    TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      size_bytes   INTEGER NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ext_files (
      key  TEXT NOT NULL REFERENCES ext_packages(key) ON DELETE CASCADE,
      path TEXT NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (key, path)
    );
    CREATE TABLE IF NOT EXISTS user_extensions (
      user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ext_id       TEXT NOT NULL,
      key          TEXT NOT NULL REFERENCES ext_packages(key),
      enabled      INTEGER NOT NULL DEFAULT 1,
      installed_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, ext_id)
    );
  `,
};

// Reads a response body, stopping at `limit` bytes.
async function readLimited(r, limit) {
  if (Number(r.headers.get('content-length')) > limit) throw new HttpError(413, 'The extension file is too large');
  const chunks = []; let size = 0;
  for await (const c of r.body) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'The extension file is too large');
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks);
}

export default {
  name: 'extensions',
  migrations: [migration],
  init(ctx) {
    const { db, router, config } = ctx;
    const fetchFn = (...a) => (ctx.fetch ?? globalThis.fetch)(...a);
    const registry = () => config.openVsxUrl || '';

    const row = (r) => {
      const summary = JSON.parse(r.summary_json);
      return {
        id: r.ext_id, version: r.version, name: r.display_name, description: r.description, publisher: r.publisher,
        enabled: !!r.enabled, adds: describe(summary), summary,
      };
    };
    const listFor = (userId) => db.prepare(`
      SELECT u.enabled, p.* FROM user_extensions u JOIN ext_packages p ON p.key = u.key
      WHERE u.user_id = ? ORDER BY p.display_name COLLATE NOCASE`).all(userId).map(row);
    const installed = (userId, id) => !!db.prepare('SELECT 1 FROM user_extensions WHERE user_id = ? AND ext_id = ?').get(userId, id);
    const gc = () => db.prepare('DELETE FROM ext_packages WHERE key NOT IN (SELECT key FROM user_extensions)').run();

    // Stores a parsed package (shared by everyone who installs the same version) and installs it for the user.
    function store(userId, pkg) {
      const key = `${pkg.id}@${pkg.version}`;
      if (!installed(userId, pkg.id) && db.prepare('SELECT COUNT(*) n FROM user_extensions WHERE user_id = ?').get(userId).n >= MAX_PER_USER) {
        throw new HttpError(400, `You can have at most ${MAX_PER_USER} extensions`);
      }
      db.exec('BEGIN');
      try {
        if (!db.prepare('SELECT 1 FROM ext_packages WHERE key = ?').get(key)) {
          let size = 0;
          for (const b of pkg.files.values()) size += b.length;
          db.prepare(`INSERT INTO ext_packages (key, ext_id, version, display_name, description, publisher, summary_json, size_bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(key, pkg.id, pkg.version, pkg.displayName, pkg.description, pkg.publisher, JSON.stringify(pkg.summary), size, Date.now());
          const ins = db.prepare('INSERT INTO ext_files (key, path, data) VALUES (?, ?, ?)');
          for (const [path, data] of pkg.files) ins.run(key, path, data);
        }
        db.prepare(`INSERT INTO user_extensions (user_id, ext_id, key, enabled, installed_at) VALUES (?, ?, ?, 1, ?)
          ON CONFLICT(user_id, ext_id) DO UPDATE SET key = excluded.key, enabled = 1`).run(userId, pkg.id, key, Date.now());
        gc(); // an update leaves the old version unused
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }

    const parse = (buf) => {
      try { return readVsix(buf); } catch (e) { if (e instanceof VsixError) throw new HttpError(400, e.message); throw e; }
    };

    // Asks the registry for an extension's download link, then downloads and parses it.
    async function fromRegistry(id, version) {
      const base = registry();
      if (!base) throw new HttpError(503, 'Installing by name is turned off on this server. Upload a .vsix file instead.');
      const [ns, name] = id.split('.');
      const meta = async (suffix) => {
        const r = await fetchFn(`${base}/api/${ns}/${name}${suffix}`, { headers: { accept: 'application/json' } }).catch(() => null);
        if (!r) throw new HttpError(502, 'Could not reach the extension registry');
        return r.ok ? r.json() : null;
      };
      // Platform-neutral build first; some extensions publish a separate build for the web.
      const m = await meta(version ? `/${version}` : '') ?? await meta(version ? `/web/${version}` : '/web/latest');
      const url = m?.files?.download;
      if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new HttpError(404, `No extension named ${id} in the registry`);
      const r = await fetchFn(url).catch(() => null);
      if (!r?.ok) throw new HttpError(502, 'Could not download the extension');
      const pkg = parse(await readLimited(r, MAX_VSIX));
      if (pkg.id !== id) throw new HttpError(400, `The registry sent ${pkg.id} instead of ${id}`);
      return pkg;
    }

    router.get('/api/extensions', ({ user }) => ({ registry: !!registry(), extensions: listFor(user.id) }));

    router.get('/api/extensions/search', async ({ query }) => {
      const base = registry();
      if (!base) return { registry: false, extensions: [] };
      const q = String(query.q ?? '').trim().slice(0, 100);
      const url = `${base}/api/-/search?size=30&query=${encodeURIComponent(q)}${q ? '' : '&sortBy=downloadCount&sortOrder=desc'}`;
      const r = await fetchFn(url, { headers: { accept: 'application/json' } }).catch(() => null);
      if (!r?.ok) throw new HttpError(502, 'Could not reach the extension registry');
      const data = await r.json();
      return {
        registry: true,
        extensions: (Array.isArray(data?.extensions) ? data.extensions : []).map((e) => ({
          id: `${e.namespace}.${e.name}`.toLowerCase(), version: String(e.version ?? ''), name: String(e.displayName || e.name || ''),
          description: String(e.description ?? '').slice(0, 300), publisher: String(e.namespace ?? ''),
          downloads: Number(e.downloadCount) || 0, icon: typeof e.files?.icon === 'string' && /^https:\/\//.test(e.files.icon) ? e.files.icon : null,
        })).filter((e) => ID_RX.test(e.id)),
      };
    }, { limit: { windowMs: 60_000, max: 60, key: 'user' } });

    router.post('/api/extensions/install', async ({ body, user }) => {
      const id = String(body.id ?? '').trim().toLowerCase();
      if (!ID_RX.test(id)) throw new HttpError(400, 'Give the extension as publisher.name');
      const version = body.version == null || body.version === '' ? null : String(body.version);
      if (version && !VERSION_RX.test(version)) throw new HttpError(400, 'Invalid version');
      const pkg = await fromRegistry(id, version);
      store(user.id, pkg);
      // An extension pack only lists other extensions: install those too (one level, the ones not installed yet).
      const packFailed = [];
      for (const dep of pkg.summary.extensionPack.slice(0, 30)) {
        if (installed(user.id, dep)) continue;
        try { store(user.id, await fromRegistry(dep, null)); } catch (e) { packFailed.push({ id: dep, error: e.message }); }
      }
      return { ok: true, id, missing: pkg.missing, packFailed, extensions: listFor(user.id) };
    }, { limit: { windowMs: 60_000, max: 20, key: 'user' } });

    router.post('/api/extensions/upload', ({ body, user }) => {
      const pkg = parse(body);
      store(user.id, pkg);
      return { ok: true, id: pkg.id, missing: pkg.missing, extensions: listFor(user.id) };
    }, { raw: true, limit: MAX_VSIX });

    router.patch('/api/extensions/:id', ({ params, body, user }) => {
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
      const r = db.prepare('UPDATE user_extensions SET enabled = ? WHERE user_id = ? AND ext_id = ?').run(body.enabled ? 1 : 0, user.id, params.id);
      if (!r.changes) throw new HttpError(404, 'Extension not installed');
      return { ok: true, extensions: listFor(user.id) };
    });

    router.delete('/api/extensions/:id', ({ params, user }) => {
      const r = db.prepare('DELETE FROM user_extensions WHERE user_id = ? AND ext_id = ?').run(user.id, params.id);
      if (!r.changes) throw new HttpError(404, 'Extension not installed');
      gc();
      return { ok: true, extensions: listFor(user.id) };
    });

    // One file of an installed extension (theme, grammar, snippets, browser code). Fetched by Kiln, never opened as a page.
    router.get('/api/extensions/:id/file', ({ params, query, user, res }) => {
      const path = String(query.path ?? '');
      const f = db.prepare(`SELECT f.data FROM user_extensions u JOIN ext_files f ON f.key = u.key
        WHERE u.user_id = ? AND u.ext_id = ? AND f.path = ?`).get(user.id, params.id, path);
      if (!f) throw new HttpError(404, 'File not found');
      const data = Buffer.from(f.data);
      res.writeHead(200, {
        'content-type': TYPES[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream',
        'content-length': data.length,
        'content-disposition': 'attachment',
        'content-security-policy': "sandbox; default-src 'none'",
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=31536000, immutable', // the client adds ?v=<version>
      });
      res.end(data);
    });
  },
};
