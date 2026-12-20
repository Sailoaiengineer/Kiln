// One-click Google and GitHub sign-in in the desktop app when it runs Kiln on this computer.
// The sign-in opens in the person's own browser (Google refuses embedded browsers), then the app claims the session:
// it sends sha256(secret) when it starts and polls POST /api/auth/oauth/handoff with the secret (server/modules/auth/oauth.js).
import { post, setToken } from '../api.js';
import { esc } from './email-model.js';

const POLL_MS = 1500;
const GIVE_UP_MS = 10 * 60e3; // the server forgets a pending sign-in after 10 minutes
const NAMES = { github: 'GitHub', google: 'Google' };
const desk = () => window.kilnDesktop;

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// null when this is not the desktop app on its own server; otherwise { github: { configured, callback }, google: {...} }.
export async function desktopSignIn() {
  try { return (await desk()?.signInStatus?.()) ?? null; } catch { return null; }
}

let run = 0; // bumps on every start or cancel, so an old poll loop stops

// Starts the browser sign-in and waits for it. onToken() runs once the app holds a session.
export async function startDesktopSignIn(provider, { say, onToken }) {
  const mine = ++run;
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const handoff = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  if (!(await desk().openSignIn(provider, handoff))) return say(`Could not open your browser for ${NAMES[provider]} sign-in.`);
  say(`Finish signing in with ${NAMES[provider]} in your browser. Kiln will continue by itself.`);
  const until = Date.now() + GIVE_UP_MS;
  while (mine === run && Date.now() < until && document.querySelector('.signin')) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (mine !== run) return;
    let r;
    try { r = await post('/api/auth/oauth/handoff', { secret }); } catch { continue; } // server busy or restarting: keep waiting
    if (r?.token) { setToken(r.token); return onToken(); }
    if (r?.error) return say(r.error === 'email_in_use' ? 'An account with this email already exists. Sign in with your password.' : `Sign-in failed (${r.error}). Try again.`);
  }
  if (mine === run && Date.now() >= until) say('Sign-in timed out. Try again.');
}

export const cancelDesktopSignIn = () => { run++; };

// Replaces the sign-in box with the setup form for one provider. Keys go straight to the app's own data folder, never to a server.
export function showSignInSetup(provider, status, { back }) {
  const host = document.querySelector('.signin .form');
  if (!host) return;
  const name = NAMES[provider];
  const where = provider === 'github'
    ? 'GitHub: Settings > Developer settings > OAuth Apps > New OAuth App. Paste the address below as the Authorization callback URL.'
    : 'Google Cloud console: APIs & Services > Credentials > Create credentials > OAuth client ID, type Desktop app.';
  host.innerHTML = `<form class="box" data-form="oauth-setup">
      <h2>Set up ${name} sign-in</h2>
      <p class="muted email-hint">One-time setup on this computer. ${esc(where)}</p>
      <label class="field"><span>Callback URL</span><input class="input" readonly value="${esc(status.callback)}" style="height:36px"></label>
      <button type="button" class="btn ghost block" data-oa="copy">Copy callback URL</button>
      <label class="field"><span>Client ID</span><input class="input" name="clientId" autocomplete="off" spellcheck="false" required style="height:36px"></label>
      <label class="field"><span>Client secret</span><input class="input" type="password" name="clientSecret" autocomplete="off" required style="height:36px"></label>
      <div class="caption" id="oa-msg" role="alert" style="color:#F85149;min-height:16px"></div>
      <button class="btn primary lg block" type="submit">Save</button>
      <button type="button" class="btn ghost block" data-oa="back">Back to sign in</button></form>`;
  const f = host.querySelector('form'), msg = host.querySelector('#oa-msg');
  host.querySelector('[data-oa=copy]').addEventListener('click', (e) => {
    navigator.clipboard?.writeText(status.callback).then(() => { e.target.textContent = 'Copied'; }, () => f.querySelector('[readonly]').select());
  });
  host.querySelector('[data-oa=back]').addEventListener('click', back);
  // Captured here so the document-level submit handler in main.js never sees this form.
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const btn = f.querySelector('[type=submit]'); btn.disabled = true;
    const r = await desk().saveSignIn(provider, f.clientId.value, f.clientSecret.value).catch((err) => ({ ok: false, error: err.message }));
    if (r?.ok) return back(`${name} sign-in is ready. Click Continue with ${name}.`);
    msg.textContent = r?.error ?? 'Could not save.';
    btn.disabled = false;
  });
  f.clientId.focus();
}
