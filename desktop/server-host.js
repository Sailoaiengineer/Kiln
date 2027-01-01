// Runs the Kiln server inside the desktop app (local mode). Plain Node, no electron import, so node:test runs it.
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';

const HOST = '127.0.0.1';
const KEY_RE = /^[0-9a-f]{64}$/;

// The server keeps its database in node:sqlite. Electron 45 ships a Node that has it.
async function checkSqlite() {
  try {
    await import('node:sqlite');
  } catch (e) {
    throw new Error(`Kiln needs node:sqlite, which this runtime does not have (${e.code ?? e.message}). Use Electron 45 or newer, or Node 22.13 or newer.`);
  }
}

// 'docker' only when `docker info` answers within timeoutMs. execFile runs the command without a shell.
export function detectSandbox({ command = 'docker', timeoutMs = 3000 } = {}) {
  return new Promise((done) => {
    execFile(command, ['info'], { timeout: timeoutMs }, (err) => done(err ? 'process' : 'docker'));
  });
}

// Reads dataRoot/secret.key, or creates it once (mode 0600). A corrupt file is an error: regenerating it
// would make every saved API key unreadable.
export async function loadOrCreateSecretKey(dataRoot) {
  const file = join(dataRoot, 'secret.key');
  const read = async () => {
    const key = (await readFile(file, 'utf8')).trim();
    if (!KEY_RE.test(key)) {
      throw new Error(`The Kiln secret key file is corrupt: ${file} must hold 64 hex characters. Restore it from a backup. Do not delete it, or saved API keys become unreadable.`);
    }
    return key;
  };
  try {
    return await read();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const key = randomBytes(32).toString('hex');
  try {
    await writeFile(file, key, { flag: 'wx', mode: 0o600 });
    return key;
  } catch (e) {
    if (e.code === 'EEXIST') return read(); // another start created it between our read and write
    throw e;
  }
}

// Google and GitHub sign-in keys the person saved in the app (dataRoot/oauth.json, mode 0600, next to secret.key).
// shortcut: stored as plain JSON like secret.key; move both to the OS keychain (safeStorage) if the data folder is ever shared.
const PROVIDERS = ['github', 'google'];
const ID_RE = /^[\w.-]{4,200}$/;
const SECRET_RE = /^[\w.-]{8,200}$/;

export async function loadOAuthKeys(dataRoot) {
  try {
    const raw = JSON.parse(await readFile(join(dataRoot, 'oauth.json'), 'utf8'));
    const out = {};
    for (const p of PROVIDERS) {
      const c = raw?.[p];
      if (ID_RE.test(c?.clientId ?? '') && SECRET_RE.test(c?.clientSecret ?? '')) out[p] = { clientId: c.clientId, clientSecret: c.clientSecret };
    }
    return out;
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[kiln] ignoring unreadable oauth.json:', e.message);
    return {};
  }
}

// Validates and saves one provider's keys. Throws an Error with a message for the person. Returns the new key set.
export async function saveOAuthKeys(dataRoot, provider, clientId, clientSecret) {
  if (!PROVIDERS.includes(provider)) throw new Error('Unknown sign-in provider.');
  const id = String(clientId ?? '').trim();
  const secret = String(clientSecret ?? '').trim();
  if (!ID_RE.test(id)) throw new Error('That Client ID does not look right. Copy it again from the provider page.');
  if (!SECRET_RE.test(secret)) throw new Error('That Client secret does not look right. Copy it again from the provider page.');
  const keys = { ...(await loadOAuthKeys(dataRoot)), [provider]: { clientId: id, clientSecret: secret } };
  const file = join(dataRoot, 'oauth.json');
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(keys, null, 2), { mode: 0o600 });
  await rename(tmp, file);
  return keys;
}

// A port that is free right now. The server then listens on it; startLocalServer retries if another process takes it first.
function freePort() {
  return new Promise((done, fail) => {
    const probe = net.createServer();
    probe.once('error', fail);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

// app.listen() never rejects, and an unhandled 'error' event would crash Electron, so listen on the HTTP server directly.
function listen(server, port) {
  return new Promise((done, fail) => {
    const onError = (e) => fail(e);
    server.once('error', onError);
    server.listen(port, HOST, () => {
      server.off('error', onError);
      done();
    });
  });
}

// Starts the Kiln server on 127.0.0.1. Resolves { url, port, sandbox, close }.
// port: the port to try first (the one used last time); when it is busy, a random free port is used instead.
// serverDir: folder holding the server's app.js (packaged builds pass process.resourcesPath/server).
// folderLocal: lets the app open real folders on this computer (off unless the app is in local mode).
export async function startLocalServer({ dataRoot, distDir, log, sandbox, serverDir, extHost, port: preferred, folderLocal = false } = {}) {
  if (!dataRoot || !distDir) throw new Error('startLocalServer needs dataRoot and distDir.');
  if (sandbox !== undefined && sandbox !== 'docker' && sandbox !== 'process') {
    throw new Error(`sandbox must be 'docker' or 'process', got '${sandbox}'.`);
  }
  await checkSqlite();
  const dist = resolve(distDir);
  const indexFile = join(dist, 'index.html');
  if (!(await stat(indexFile).catch(() => null))?.isFile()) {
    throw new Error(`The web app is not built: ${indexFile} is missing. Run "npm run build" in the project folder first.`);
  }
  const root = resolve(dataRoot);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  const secretKey = await loadOrCreateSecretKey(root);
  const chosenSandbox = sandbox ?? 'process'; // run files with the languages installed on this PC (Docker images are not shipped)
  const oauthKeys = await loadOAuthKeys(root);
  const { createApp } = await import(serverDir ? pathToFileURL(join(resolve(serverDir), 'app.js')).href : '../server/app.js');

  for (let attempt = 1; attempt <= 2; attempt++) {
    const port = attempt === 1 && preferred ? preferred : await freePort();
    const url = `http://${HOST}:${port}`;
    const app = await createApp({
      dbPath: join(root, 'kiln.db'),
      dataDir: join(root, 'data'),
      secretKey,
      sandbox: chosenSandbox,
      publicUrl: url,
      distDir: dist,
      log,
      ...oauthKeys, // overrides GITHUB_/GOOGLE_CLIENT_* env only for a provider saved in the app
      oauthHandoff: true, // sign-in finishes in the system browser and is claimed by the app (server/modules/auth/oauth.js)
      localSignIn: true, // the app window trades issueLocalSecret() for its session (server/modules/auth/index.js)
      githubRepoOAuth: false,
      extHost, // { engineDir, dataDir, projectsDir }: runs VS Code extensions (server/modules/exthost)
      aiKeys: process.env.KILN_AI_KEYS !== 'off', // KILN_AI_KEYS=off: keep no AI keys; config.js rejects other values
      folderLocal: folderLocal === true, // real folders (server/modules/folder); only this local server ever gets it
    });
    try {
      await listen(app.server, port);
    } catch (e) {
      await app.close();
      // EACCES: Windows refuses ports inside its excluded ranges (Hyper-V, WSL and Docker reserve new ones at each
      // start), so the port saved last time can be refused after a restart. Only the saved port is retried this way.
      if (attempt < 2 && (e.code === 'EADDRINUSE' || (e.code === 'EACCES' && preferred))) continue;
      throw e;
    }
    let closing;
    const { config } = app.ctx;
    return {
      url, port, sandbox: chosenSandbox, close: () => (closing ??= app.close()),
      // The extension engine's origin (http://127.0.0.1:<port>) while it runs, else null. It starts on first use and may restart on another port.
      engineOrigin: () => { const a = app.ctx.services.exthost?.authority(); return a ? `http://${a}` : null; },
      // What the setup screen shows. Never the secrets.
      oauthStatus: () => Object.fromEntries(PROVIDERS.map((p) => [p, {
        configured: Boolean(config[p]?.clientId && config[p]?.clientSecret),
        callback: `${url}/api/auth/oauth/${p}/callback`,
      }])),
      // Saves the keys and turns the provider on at once: the auth routes read config[p] on every request.
      setOAuth: async (provider, clientId, clientSecret) => {
        const keys = await saveOAuthKeys(root, provider, clientId, clientSecret);
        config[provider] = keys[provider];
      },
      // A new random one-time secret for the app window. Only its hash goes to the server, and it is never written to disk or logged.
      issueLocalSecret: () => {
        const secret = randomBytes(32).toString('base64url');
        app.ctx.services.auth.setLocalClaim(createHash('sha256').update(secret).digest('hex'));
        return secret;
      },
    };
  }
  throw new Error('Could not find a free port for the Kiln server.');
}
