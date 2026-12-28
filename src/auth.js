// Sign-in client for the server's auth endpoints. Tokens are stored through api.js; the only browser globals used are location and history.
import { get, post, setToken } from './api.js';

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
  return (await get('/api/auth/me')).user;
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

// Marks this tab as the one that asked to sign in, so a link carrying someone else's #auth= token is refused.
const STARTED = 'kiln.oauth';
export function startOAuth(provider) {
  try { sessionStorage.setItem(STARTED, '1'); } catch { /* storage blocked */ }
  location.href = oauthUrl(provider);
}
function startedHere() {
  try { const on = sessionStorage.getItem(STARTED) === '1'; sessionStorage.removeItem(STARTED); return on; } catch { return false; }
}

// Reads #auth=<token> or #auth-error=<code> left by the OAuth callback, then strips the fragment from the URL.
// Returns { signedIn: true }, { error: code }, or null when the page carries no auth fragment.
export function consumeAuthFragment() {
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get('auth');
  const error = params.get('auth-error');
  if (!token && !error) return null;
  history.replaceState(null, '', location.pathname + location.search);
  const ours = startedHere();
  if (error) return { error };
  if (!ours) return { error: 'state' };
  if (!/^[\w-]{20,}$/.test(token)) return { error: 'invalid' };
  setToken(token);
  return { signedIn: true };
}
