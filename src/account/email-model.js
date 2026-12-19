// Pure helpers for the email screens: link parsing, banner state, error and password messages. No DOM, so node:test can cover them.

// Tokens are 32 random bytes in base64url (43 characters, no padding), see the server contract.
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

// Reads '#verify=<token>' or '#reset=<token>' (the hash without '#'). A malformed token comes back as token: null, so the UI shows the invalid-link state without calling the server.
export function parseEmailLink(hash) {
  const m = /^(verify|reset)=([\s\S]*)$/.exec(hash);
  if (!m) return null;
  return { kind: m[1], token: TOKEN.test(m[2]) ? m[2] : null };
}

// Takes the link out of the address bar at once, so the token is not left in history or on screen. Returns the link or null.
export function takeEmailLink(loc, hist) {
  const link = parseEmailLink(loc.hash.slice(1));
  if (!link) return null;
  hist.replaceState(null, '', loc.pathname + loc.search);
  return link;
}

// The banner for a signed-in user: 'unverified' asks to verify, 'link' says the last link failed. Dismissed or already verified means no banner.
export function bannerView({ emailVerified, linkError, dismissed }) {
  if (dismissed || emailVerified !== false) return null;
  return linkError ? 'link' : 'unverified';
}

// True only for the server's invalid-link answer. A weak password is also a 400, and must not be taken for a dead link.
export function isLinkInvalid(e) {
  return e?.status === 400 && /link is invalid/i.test(e.message ?? '');
}

// Message for a failed request. 429 gets a plain sentence; the server text never says whether an account exists.
export function emailError(e) {
  if (e?.status === 429) return 'Too many requests. Please wait a while and try again.';
  return e?.message || 'Something went wrong. Try again.';
}

// Same rule the signup form enforces (minlength 10). Returns the message to show, or null when the pair is fine.
export function passwordProblem(password, confirm) {
  if (String(password).length < 10) return 'Use at least 10 characters.';
  if (password !== confirm) return 'The two passwords don’t match.';
  return null;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
