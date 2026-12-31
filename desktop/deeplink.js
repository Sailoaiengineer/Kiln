// Pure kiln:// link handling. No electron import: main.js passes the Electron objects in.
import { resolve } from 'node:path';

const MAX_LENGTH = 512;
// Invite token: randomBytes(24).toString('base64url') (server/modules/projects/index.js).
// Project id: newId('p_') = 'p_' + 9 random bytes as base64url (server/lib/access.js).
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const PROJECT_ID = /^p_[A-Za-z0-9_-]{12}$/;
const PREFIX = 'kiln://';
// Sign-in answers for an extension: kiln://<publisher>.<name>/<anything>. VS Code asks the person before it hands one over.
const EXTENSION = /^kiln:\/\/[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*(\/|\?|$)/i;
const MAX_EXTENSION_LENGTH = 8192;

export function parseDeepLink(url) {
  if (typeof url === 'string' && url.length <= MAX_EXTENSION_LENGTH && EXTENSION.test(url) && !/[\s\x00-\x1f\x7f]/.test(url)) return { kind: 'extension', url };
  if (typeof url !== 'string' || url.length > MAX_LENGTH || /[\s\x00-\x1f\x7f]/.test(url)) return null;
  if (url.slice(0, PREFIX.length).toLowerCase() !== PREFIX) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  // URL() silently drops empty ports and empty query/fragment markers, so require the input to be exactly host + path.
  if (u.protocol !== 'kiln:' || `${PREFIX}${u.hostname}${u.pathname}` !== PREFIX + url.slice(PREFIX.length)) return null;
  const seg = u.pathname.slice(1);
  if (u.hostname === 'invite' && TOKEN.test(seg)) return { kind: 'invite', token: seg };
  if (u.hostname === 'open' && PROJECT_ID.test(seg)) return { kind: 'open', projectId: seg };
  return null;
}

export function routeFor(link) {
  if (link?.kind === 'invite' && typeof link.token === 'string' && TOKEN.test(link.token)) return `#invite=${link.token}`;
  if (link?.kind === 'open' && typeof link.projectId === 'string' && PROJECT_ID.test(link.projectId)) return `#open=${link.projectId}`;
  return null;
}

// Windows and Linux pass the link in argv, after any flags. Returns the parsed link or null.
export function findDeepLinkArg(argv) {
  for (const arg of argv ?? []) {
    if (typeof arg !== 'string' || !/^kiln:\/\//i.test(arg)) continue;
    const link = parseDeepLink(arg);
    if (link) return link;
  }
  return null;
}

// Electron docs: in dev (`electron .`) the app path must be passed as well; packaged apps need only the scheme.
export function registerProtocol(app, { execPath, argv = [], isDefaultApp = false } = {}) {
  if (!isDefaultApp) return app.setAsDefaultProtocolClient('kiln');
  if (argv.length < 2) return false;
  return app.setAsDefaultProtocolClient('kiln', execPath, [resolve(argv[1])]);
}
