// Entry point of the Kiln app artifact: loads SQLite, starts Kiln's server in the page, then the normal Kiln client.
import './shims/globals.js';
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { boot as sqlBoot } from './shims/sqlite.js';
import { files as memFiles } from './shims/fs.js';
import { loadSaved, createSaver, onlyTab } from './storage.js';
import { installBridge, ensureClaudeSource } from './bridge.js';
import { claudeFetch } from './claude-ai.js';
import { setupDesktop } from './desktop.js';
import { claudeSignIn } from './claude-signin.js';

const splash = document.getElementById('boot');
const status = (t) => { const el = document.getElementById('boot-status'); if (el) el.textContent = t; };

// Shown while the workspace cannot be stored: closing the tab then loses work.
function showSaveState(s) {
  document.documentElement.dataset.kilnSave = s;
  const old = document.getElementById('kiln-unsaved');
  if (s !== 'unsaved') { if (s === 'saved') old?.remove(); return; }
  if (old) return;
  const el = Object.assign(document.createElement('div'), { id: 'kiln-unsaved', textContent: 'Kiln cannot save in this browser right now (storage is full or blocked). Copy your work before you close this tab.' });
  el.setAttribute('role', 'alert');
  el.style.cssText = 'position:fixed;left:0;right:0;bottom:22px;z-index:1000;padding:8px 16px;background:#5A1D1D;color:#fff;font:13px/18px system-ui,sans-serif;text-align:center';
  document.body.append(el);
}

async function start() {
  await onlyTab(status);
  status('Loading the database engine');
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  sqlBoot.SQL = SQL;
  const { saved, cloud } = await loadSaved(status);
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
    app.ctx.services.sync.flush(); // edits still waiting for the sync module's own timer
    raw.exec('DELETE FROM _app_files');
    for (const [p, b] of memFiles) raw.run('INSERT INTO _app_files (path, data) VALUES (?, ?)', [p, b]);
    return app.db.export();
  };
  saver = createSaver(exportBytes, cloud, showSaveState);
  if (!saved) saver.touch();

  if (!localStorage.getItem('kiln.token')) {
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

start().catch((e) => {
  console.error(e);
  status('Kiln could not start: ' + (e?.message ?? e));
  document.getElementById('boot')?.classList.add('failed');
});
