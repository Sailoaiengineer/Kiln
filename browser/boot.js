// Entry point of the Kiln app artifact: loads SQLite, starts Kiln's server in the page, then the normal Kiln client.
import './shims/globals.js';
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { boot as sqlBoot } from './shims/sqlite.js';
import { files as memFiles } from './shims/fs.js';
import { loadSaved, createSaver } from './storage.js';
import { installBridge, ensureClaudeSource } from './bridge.js';
import { claudeFetch } from './claude-ai.js';
import { setupDesktop } from './desktop.js';
import { claudeSignIn } from './claude-signin.js';
import { readStoredSecret, writeStoredSecret, resolveSecret, stripSecretFromDb } from './secret.js';
import { markVerifiedUser, userIdForToken } from './verify.js';
import { sha256 } from '../server/lib/access.js';

const splash = document.getElementById('boot');
const status = (t) => { const el = document.getElementById('boot-status'); if (el) el.textContent = t; };

async function start() {
  status('Loading the database engine');
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  sqlBoot.SQL = SQL;
  const { saved, cloud } = await loadSaved(status);
  sqlBoot.bytes = saved?.bytes ?? null;

  // App-level rows kept beside Kiln's own tables: files (3D assets). The AI encryption key stays out of this database.
  let fromDb = null;
  if (sqlBoot.bytes) {
    const peek = new SQL.Database(sqlBoot.bytes);
    try {
      fromDb = peek.exec("SELECT v FROM _app_meta WHERE k = 'secret'")[0]?.values[0][0] ?? null;
      for (const [p, b] of peek.exec('SELECT path, data FROM _app_files')[0]?.values ?? []) memFiles.set(p, Buffer.from(b));
    } catch { /* first version had no app tables */ }
    peek.close();
  }
  const resolved = resolveSecret({ local: readStoredSecret(localStorage), fromDb });
  const secret = resolved.secret;
  writeStoredSecret(localStorage, secret);

  status('Starting Kiln');
  const { createBrowserApp } = await import('./host.js');
  let saver = null;
  const app = await createBrowserApp({
    secretKey: secret,
    fetch: claudeFetch(globalThis.fetch.bind(globalThis)),
    onWrite: () => { markVerified(); saver?.touch(); },
  });
  const raw = app.db.raw;
  // No mail leaves the app, so the signed-in local account counts as verified. Other accounts do not.
  function markVerified() {
    markVerifiedUser(raw, userIdForToken(app.db, localStorage.getItem('kiln.token'), sha256));
  }
  raw.exec(`CREATE TABLE IF NOT EXISTS _app_meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS _app_files (path TEXT PRIMARY KEY, data BLOB);`);
  stripSecretFromDb(raw);
  const exportBytes = () => {
    stripSecretFromDb(raw);
    raw.exec('DELETE FROM _app_files');
    for (const [p, b] of memFiles) raw.run('INSERT INTO _app_files (path, data) VALUES (?, ?)', [p, b]);
    return app.db.export();
  };
  saver = createSaver(exportBytes, cloud, (s) => document.documentElement.dataset.kilnSave = s);
  if (!saved) saver.touch();

  if (!localStorage.getItem('kiln.token')) {
    status('Signing you in with your Claude account');
    const token = await claudeSignIn(app.db).catch((e) => { console.warn('[kiln] Claude sign-in failed', e); return null; });
    if (token) { localStorage.setItem('kiln.token', token); markVerified(); saver.touch(); }
  } else {
    markVerified();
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
