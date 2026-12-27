// Entry point of the Kiln app artifact: loads SQLite, starts Kiln's server in the page, then the normal Kiln client.
import './shims/globals.js';
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { boot as sqlBoot } from './shims/sqlite.js';
import { files as memFiles } from './shims/fs.js';
import { holdTab, loadSaved, createSaver } from './storage.js';
import { installBridge, ensureClaudeSource } from './bridge.js';
import { claudeFetch } from './claude-ai.js';
import { setupDesktop } from './desktop.js';
import { claudeSignIn } from './claude-signin.js';
import { userForToken } from '../server/lib/access.js';

const splash = document.getElementById('boot');
const status = (t) => { const el = document.getElementById('boot-status'); if (el) el.textContent = t; };

async function start() {
  await holdTab(status);
  status('Loading the database engine');
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  sqlBoot.SQL = SQL;
  const ownerOf = (bytes) => {
    const d = new SQL.Database(bytes);
    try { return d.exec("SELECT subject FROM oauth_identities WHERE provider = 'claude'")[0]?.values[0][0] ?? null; } catch { return null; } finally { d.close(); }
  };
  const { saved, store } = await loadSaved(status, ownerOf);
  sqlBoot.bytes = saved?.bytes ?? null;

  // App-level rows kept beside Kiln's own tables: the key that seals saved AI keys, and files (3D assets).
  let secret = null;
  if (sqlBoot.bytes) {
    const peek = new SQL.Database(sqlBoot.bytes);
    try {
      secret = peek.exec("SELECT v FROM _app_meta WHERE k = 'secret'")[0]?.values[0][0] ?? null;
      for (const [p, b] of peek.exec('SELECT path, data FROM _app_files')[0]?.values ?? []) memFiles.set(p, Buffer.from(b));
    } catch { /* first version had no app tables */ }
    peek.close();
  }
  secret ??= [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

  status('Starting Kiln');
  const { createBrowserApp } = await import('./host.js');
  let saver = null;
  const app = await createBrowserApp({ secretKey: secret, fetch: claudeFetch(globalThis.fetch.bind(globalThis)), onWrite: () => { markVerified(); saver?.touch(); } });
  const raw = app.db.raw;
  // No mail leaves the app, so accounts made here count as verified.
  function markVerified() { raw.exec('UPDATE users SET email_verified = 1 WHERE email_verified = 0'); }
  raw.exec(`CREATE TABLE IF NOT EXISTS _app_meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS _app_files (path TEXT PRIMARY KEY, data BLOB);`);
  raw.run("INSERT OR IGNORE INTO _app_meta (k, v) VALUES ('secret', ?)", [secret]);
  const exportBytes = () => {
    app.ctx.services.sync.flush(); // typed text reaches the database up to 5 s late
    raw.exec('DELETE FROM _app_files');
    for (const [p, b] of memFiles) raw.run('INSERT INTO _app_files (path, data) VALUES (?, ?)', [p, b]);
    return app.db.export();
  };
  saver = createSaver(exportBytes, store, (s) => {
    document.documentElement.dataset.kilnSave = s;
    if (s === 'conflict') showConflict();
  });
  if (!saved) saver.touch();

  // A token from another account's database, or an expired one, counts as none.
  if (!userForToken(app.db, localStorage.getItem('kiln.token'))) {
    localStorage.removeItem('kiln.token');
    status('Signing you in with your Claude account');
    const token = await claudeSignIn(app.db).catch((e) => { console.warn('[kiln] Claude sign-in failed', e); return null; });
    if (token) { localStorage.setItem('kiln.token', token); markVerified(); saver.touch(); }
  }
  installBridge(app);
  await ensureClaudeSource(app, localStorage.getItem('kiln.token')).catch(() => {});
  status('Opening your workspace');
  await import('../src/main.js');
  splash?.remove();
  setupDesktop();
}

function showConflict() {
  const bar = document.createElement('div');
  bar.className = 'kiln-install'; bar.setAttribute('role', 'alert');
  bar.innerHTML = '<span>Kiln was changed on another device. Copy anything you just wrote here, then reload to get the latest.</span><button class="primary" type="button">Reload</button>';
  bar.querySelector('button').onclick = () => location.reload();
  document.body.append(bar);
}

start().catch((e) => {
  console.error(e);
  status('Kiln could not start: ' + (e?.message ?? e));
  document.getElementById('boot')?.classList.add('failed');
});
