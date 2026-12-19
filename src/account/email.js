// Email screens: the #verify= and #reset= links, the Forgot password form, the verification banner and the email status in Settings.
// main.js passes toast, showSignIn and signOut in through initEmail; the rest is found by element id.
import { icon } from '../icons.js';
import * as auth from '../auth.js';
import { getToken } from '../api.js';
import { bannerView, emailError, esc, isLinkInvalid, passwordProblem } from './email-model.js';
import './email.css';

const $ = (s) => document.querySelector(s);
let deps = { toast() {}, showSignIn() {}, signOut() {} };
export function initEmail(d) { deps = d; }

// emailVerified is undefined until /api/auth/me has answered, and then no banner or status is shown.
const IDLE = { busy: false, sent: false, error: '' };
const state = { emailVerified: undefined, linkError: false, dismissed: false, resend: { ...IDLE } };

// Sign-in page message after a password reset. A toast would be wiped when the sign-in page re-renders, so it lives in the page.
let notice = '';
export const noticeHtml = () => (notice ? `<p class="email-msg ok" role="status">${esc(notice)}</p>` : '');
export const clearNotice = () => { notice = ''; };

// Called by route() for #verify= and #reset=. Returns true when the link takes over the page.
export function handleEmailLink(link) {
  if (link.kind === 'reset') { renderReset(link.token); return true; }
  if (getToken()) { verifyLink(link.token, true); return false; }
  renderCard('Verifying your email', 'One moment.', '');
  verifyLink(link.token, false);
  return true;
}

async function verifyLink(token, signedIn) {
  if (!token) return verifyFailed(signedIn, null); // bad shape: no request
  try {
    await auth.verifyEmail(token);
    if (signedIn) { state.linkError = false; deps.toast('Email verified'); await loadAccount(); }
    else { deps.showSignIn(); deps.toast('Email verified'); }
  } catch (e) { verifyFailed(signedIn, e); }
}

// A null error means the link was malformed, which counts as invalid.
function verifyFailed(signedIn, e) {
  const invalid = !e || isLinkInvalid(e);
  if (signedIn) {
    if (invalid) state.linkError = true; else deps.toast(emailError(e), 'triangle-alert');
    return renderAccount();
  }
  renderCard(
    invalid ? 'This link didn’t work' : 'Couldn’t verify your email',
    invalid ? 'This link is invalid or has expired. Sign in and request a new one.' : emailError(e),
    '<button class="btn primary lg block" data-act="email-signin">Sign in</button>',
  );
}

const NEW_LINK = '<button class="btn primary lg block" data-act="email-new-link">Request a new link</button>';
function renderCard(title, text, action) {
  $('#app').innerHTML = `<div class="signin solo"><div class="form"><div class="box" role="status"><h2>${esc(title)}</h2><p class="muted email-hint">${esc(text)}</p>${action}</div></div></div>`;
}

let resetToken = null;
function renderReset(token) {
  resetToken = token;
  if (!token) return renderCard('This link didn’t work', 'This link is invalid or has expired.', NEW_LINK);
  $('#app').innerHTML = `<div class="signin solo"><div class="form"><form class="box" data-form="reset">
      <h2>Choose a new password</h2>
      <p class="muted email-hint">At least 10 characters. Setting it signs you out everywhere.</p>
      <label class="field"><span>New password</span><input class="input" type="password" name="password" autocomplete="new-password" minlength="10" required style="height:36px"></label>
      <label class="field"><span>Confirm password</span><input class="input" type="password" name="confirm" autocomplete="new-password" minlength="10" required style="height:36px"></label>
      <div class="email-msg err" id="em-err" role="alert"></div>
      <button class="btn primary lg block" type="submit">Set password</button></form></div></div>`;
}

async function submitReset(f) {
  const err = f.querySelector('#em-err'), btn = f.querySelector('[type=submit]');
  const problem = passwordProblem(f.password.value, f.confirm.value);
  if (problem) return setMsg(err, problem, false);
  btn.disabled = true;
  try {
    await auth.resetPassword(resetToken, f.password.value);
    resetToken = null;
    notice = 'Password updated. Sign in with your new password.';
    deps.signOut(); // every session was revoked: tear down and show sign-in
  } catch (e) {
    if (isLinkInvalid(e)) { resetToken = null; return renderCard('This link didn’t work', 'This link is invalid or has expired.', NEW_LINK); }
    setMsg(err, emailError(e), false);
    btn.disabled = false;
  }
}

// Replaces the sign-in box with the Forgot password form.
export function showForgot() {
  const host = $('.signin .form');
  if (!host) return;
  host.innerHTML = `<form class="box" data-form="forgot">
      <h2>Reset your password</h2>
      <p class="muted email-hint">We’ll email you a link to choose a new password.</p>
      <label class="field"><span>Email</span><input class="input" type="email" name="email" autocomplete="email" placeholder="you@studio.com" required style="height:36px"></label>
      <div class="email-msg" id="fp-msg" role="status"></div>
      <button class="btn primary lg block" type="submit">Send link</button>
      <button type="button" class="btn ghost block" data-act="email-signin">Back to sign in</button></form>`;
  host.querySelector('input')?.focus();
}

async function submitForgot(f) {
  const btn = f.querySelector('[type=submit]'), msg = f.querySelector('#fp-msg');
  btn.disabled = true;
  try {
    await auth.forgotPassword(f.email.value.trim());
    // Same text whether or not the account exists.
    setMsg(msg, 'If an account exists for that email, we sent a link. Check your inbox.', true);
  } catch (e) { setMsg(msg, emailError(e), false); }
  finally { btn.disabled = false; }
}

export function emailSubmit(f) {
  return f.dataset.form === 'forgot' ? submitForgot(f) : submitReset(f);
}

function setMsg(el, text, ok) {
  el.textContent = text;
  el.classList.toggle('err', !ok);
}

// Banner for signed-in users who have not verified. Dismiss hides it until the page reloads.
function bannerHtml(view) {
  const link = view === 'link';
  return `<div class="verify-banner" role="status">${icon('mail', 15)}<span>${link ? 'This link is invalid or has expired.' : 'Verify your email to keep your account safe.'}</span>${resendHtml('btn ghost', link ? 'Send a new link' : 'Resend email')}<button class="icon-btn" data-act="verify-dismiss" aria-label="Dismiss">${icon('x', 14)}</button></div>`;
}

// Shared by the banner and Settings: a Resend button that turns into 'Sent' or shows the error.
function resendHtml(cls, label) {
  const r = state.resend;
  if (r.sent) return '<span class="badge ok">Sent</span>';
  return `<button class="${cls}" data-act="verify-resend"${r.busy ? ' disabled' : ''}>${r.busy ? 'Sending…' : label}</button>${r.error ? `<span class="email-msg err" role="alert">${esc(r.error)}</span>` : ''}`;
}

// Settings > Profile, Email address row.
export function emailStatusHtml() {
  const v = state.emailVerified;
  if (v === undefined) return '';
  if (v) return '<span class="badge ok">Verified</span>';
  return `<span class="badge">Not verified</span><span class="faint">·</span>${resendHtml('link-btn', 'Resend')}`;
}

function renderAccount() {
  const banner = $('#verify-banner');
  if (banner) { const view = bannerView(state); banner.innerHTML = view ? bannerHtml(view) : ''; }
  const status = $('#email-status');
  if (status) status.innerHTML = emailStatusHtml();
}

// Takes the user from /api/auth/me (the route, boot and Settings call this).
export function noteAccount(user) {
  state.emailVerified = typeof user?.emailVerified === 'boolean' ? user.emailVerified : undefined;
  renderAccount();
  return user;
}

export async function loadAccount() {
  try { return noteAccount(await auth.me()); } catch { return null; }
}

async function resend() {
  if (state.resend.busy) return;
  state.resend = { busy: true, sent: false, error: '' };
  renderAccount();
  try {
    await auth.resendVerification();
    state.resend = { busy: false, sent: true, error: '' };
    deps.toast('Verification email sent', 'send');
  } catch (e) {
    if (e?.status === 409) { state.resend = { ...IDLE }; return loadAccount(); } // already verified: refresh the status
    state.resend = { busy: false, sent: false, error: emailError(e) };
  }
  renderAccount();
}

// Click handlers for the data-act buttons this module renders; main.js merges them into its event map.
export const emailActions = {
  forgot: () => showForgot(),
  'email-signin': () => deps.showSignIn(),
  'email-new-link': () => { deps.showSignIn(); showForgot(); },
  'verify-resend': () => resend(),
  'verify-dismiss': () => { state.dismissed = true; renderAccount(); },
};
