// Sign-in client for the server's auth endpoints. Tokens are stored through api.js; the browser globals used are location, history and window.kilnDesktop.
import { get, getToken, post, setToken } from './api.js';

// True when the server runs as this computer's one local account (desktop app on This computer). Set by claimLocalSession() and me().
let local = false;
export const isLocalOnly = () => local;

// Desktop app on This computer: trades the app's one-time secret for a session, so the app opens with no sign-in.
// Returns the user, or null when there is no secret or the server refuses it (for example, two or more accounts).
export async function claimLocalSession() {
  const secret = await window.kilnDesktop?.localSecret?.().catch(() => null);
  if (!secret) return null;
  // Plain fetch: a refused secret must not sign the page out the way api.js does on 401.
  const r = await fetch('/api/auth/local', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret }) }).catch(() => null);
  if (!r?.ok) return null;
  const { token, user } = await r.json();
  setToken(token);
  local = !!user.local;
  return user;
}

// Desktop app start: the window needs a live session. A stored token the server no longer accepts (expired, or the local
// database was reset) is replaced by trading the secret again. Plain fetch, so api.js does not sign the page out on 401.
export async function ensureLocalSession() {
  if (!window.kilnDesktop?.localSecret) return null;
  const t = getToken();
  if (t) {
    const r = await fetch('/api/auth/me', { headers: { authorization: `Bearer ${t}` } }).catch(() => null);
    if (r?.ok) { local = !!(await r.json()).user.local; return null; }
  }
  return claimLocalSession();
}

export async function signUp({ email, name, password }) {
  const { token, user } = await post('/api/auth/signup', { email, name, password });
  setToken(token);
  return user;
}

export async function signIn({ email, password }) {
  const { token, user } = await post('/api/auth/login', { email, password });
  setToken(token);
  return user;
}

// Clears the local token even when the server call fails, so the UI always ends signed out.
export async function signOut() {
  try { await post('/api/auth/logout'); } finally { setToken(null); }
}

export async function me() {
  const user = (await get('/api/auth/me')).user;
  local = !!user.local;
  return user;
}

export const providers = () => get('/api/auth/providers');

// Email verification and password reset. Verify works signed out (the token is the credential) and returns the user.
export async function verifyEmail(token) {
  return (await post('/api/auth/verify', { token })).user;
}

export const resendVerification = () => post('/api/auth/verify/send');

export const forgotPassword = (email) => post('/api/auth/forgot', { email });

// Revokes every session of the user, so the caller must sign in again.
export const resetPassword = (token, password) => post('/api/auth/reset', { token, password });

// OAuth starts with a full-page redirect (the server answers 302), so this returns a path to assign to location.href.
export const oauthUrl = (provider) => `/api/auth/oauth/${encodeURIComponent(provider)}/start`;

// Reads #auth=<token> or #auth-error=<code> left by the OAuth callback, then strips the fragment from the URL.
// Returns { signedIn: true }, { error: code }, or null when the page carries no auth fragment.
export function consumeAuthFragment() {
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get('auth');
  const error = params.get('auth-error');
  if (!token && !error) return null;
  history.replaceState(null, '', location.pathname + location.search);
  if (error) return { error };
  if (!/^[\w-]{20,}$/.test(token)) return { error: 'invalid' };
  setToken(token);
  return { signedIn: true };
}
