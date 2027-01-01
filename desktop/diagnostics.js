// Logs why the app, a window or a child process goes away, so a run on Windows tells us why Kiln quit.
// Only listens and logs: nothing here changes what the app does. Takes the electron objects as arguments, so it runs in plain node.

// app: Electron's app. proc: process (its 'exit' event has the exit code).
export function watchApp(app, log, proc = process) {
  app.on('window-all-closed', () => log('diag: all windows closed'));
  app.on('before-quit', () => log('diag: before-quit'));
  app.on('will-quit', () => log('diag: will-quit'));
  app.on('quit', (_event, exitCode) => log('diag: quit, exit code', exitCode));
  // A renderer or helper (GPU, network, utility) that crashed or was killed. Neither quits the app by itself.
  app.on('render-process-gone', (_event, contents, details) =>
    log('diag: renderer gone:', details?.reason, 'exit code', details?.exitCode, 'url', originOf(safe(() => contents?.getURL())))
  );
  app.on('child-process-gone', (_event, details) =>
    log('diag: child process gone:', details?.type, details?.name ?? '', details?.reason, 'exit code', details?.exitCode)
  );
  proc.on?.('exit', (code) => log('diag: process exit, code', code));
}

// win: a BrowserWindow. name: 'app' or 'picker', for the log.
export function watchWindow(win, name, log) {
  const wc = win.webContents;
  // Closing by the page (window.close()), the user, the OS or the DevTools protocol (Browser.close) all land here.
  win.on('close', () => log(`diag: ${name} window closing`));
  win.on('closed', () => log(`diag: ${name} window closed`));
  win.on('unresponsive', () => log(`diag: ${name} window not responding`));
  win.on('responsive', () => log(`diag: ${name} window responding again`));
  // A reload or a new page in the window. Only the origin and path are logged: hashes and queries can carry tokens.
  wc.on('did-start-navigation', (details) => {
    if (details?.isMainFrame && !details.isSameDocument) log(`diag: ${name} page loading`, pathOf(details.url));
  });
  wc.on('destroyed', () => log(`diag: ${name} page destroyed`));
  watchFrames(wc, name, log);
}

// Errors from the page and from its frames: an extension's webview (Claude Code, Codex) is an iframe with a service worker, and a
// blank one says why only here: a frame that failed to load, a refused CSP, a service worker that did not register, a script error.
// Errors and warnings only, each distinct message once, at most MAX_FRAME_LOGS per window, with tokens cut out.
const MAX_FRAME_LOGS = 300;
export function watchFrames(wc, name, log) {
  const seen = new Set();
  const once = (line) => {
    line = redact(line).slice(0, 600);
    if (seen.has(line) || seen.size >= MAX_FRAME_LOGS) return;
    seen.add(line);
    log(line);
    if (seen.size === MAX_FRAME_LOGS) log(`diag: ${name} page: more errors not logged`);
  };
  wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame && code !== -3) once(`diag: ${name} frame failed to load: ${code} ${description} ${pathOf(url)}`); // -3: aborted, not an error
  });
  wc.on('did-fail-provisional-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame && code !== -3) once(`diag: ${name} frame failed to start loading: ${code} ${description} ${pathOf(url)}`);
  });
  // Electron 35 and later pass one details object ({ level: 'error', message, sourceId, lineNumber, frame }); older ones pass
  // (event, level number, message, line, sourceId).
  wc.on('console-message', (details, oldLevel, oldMessage, oldLine, oldSource) => {
    const level = typeof details?.level === 'string' ? details.level : ['verbose', 'info', 'warning', 'error'][oldLevel] ?? '';
    if (level !== 'error' && level !== 'warning') return;
    const message = details?.message ?? oldMessage ?? '';
    const source = details?.sourceId ?? oldSource ?? '';
    const frame = safe(() => details?.frame?.url) ?? '';
    const where = frame && frame !== safe(() => wc.getURL()) ? ` [frame ${pathOf(frame)}]` : '';
    once(`diag: ${name} console ${level}: ${message} (${pathOf(source) || source}:${details?.lineNumber ?? oldLine ?? ''})${where}`);
  });
}

// Connection tokens and invite codes never reach the log file.
export const redact = (text) => String(text).replace(/\b(tkn|token|invite|code|secret|key)=[^&\s#'"]+/gi, '$1=…');

// Kiln's main-process log. A Windows app has no console, so every line also goes to a file: %APPDATA%\Kiln\logs\main.log
// (the last one, over 5 MB, is kept as main.old.log). dir: () => the folder, asked at the first line. Never throws.
export function fileLog(dir, { fs, join, max = 5e6, now = () => new Date() }) {
  let file = null, broken = false;
  return (...args) => {
    if (broken) return;
    try {
      if (!file) { const d = dir(); fs.mkdirSync(d, { recursive: true }); file = join(d, 'main.log'); }
      try { if (fs.statSync(file).size > max) fs.renameSync(file, join(dir(), 'main.old.log')); } catch { /* no file yet */ }
      const text = args.map((a) => (a instanceof Error ? a.stack ?? a.message : typeof a === 'string' ? a : safe(() => JSON.stringify(a)) ?? String(a))).join(' ');
      fs.appendFileSync(file, `${now().toISOString()} ${redact(text)}\n`);
    } catch { broken = true; }
  };
}

const safe = (fn) => { try { return fn(); } catch { return null; } };
function originOf(url) { try { return new URL(url).origin; } catch { return ''; } }
function pathOf(url) { try { const u = new URL(url); return u.origin === 'null' ? u.protocol : u.origin + u.pathname; } catch { return ''; } }
