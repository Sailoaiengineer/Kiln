// Email verification and password reset. Tokens are 32 random bytes, emailed once; only their sha256 is stored, and each works once.
import { randomBytes } from 'node:crypto';
import { HttpError, str } from '../../lib/http.js';
import { sha256 } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { createLimiter } from '../../lib/ratelimit.js';

const HOUR = 60 * 60e3;
const VERIFY_MS = 24 * HOUR;
const RESET_MS = HOUR;
const INVALID_LINK = 'This link is invalid or has expired';
// Per-IP limits go through the router's route option, as in index.js.
const FORGOT_IP = { windowMs: HOUR, max: 10, key: 'ip' };
const RESET_IP = { windowMs: HOUR, max: 20, key: 'ip' }; // each reset attempt may cost a scrypt hash
const RESEND_MAX = 3; // verification mails per user per hour
const FORGOT_EMAIL_MAX = 3; // reset mails per address per hour; counted for every address, known or not

const trim = (v) => (typeof v === 'string' ? v.trim() : v);

// Refuses with 429 once the key is over the limit. The message never says whether an account exists.
function throttle(res, limiter, key, message) {
  if (limiter.take(key)) return;
  res.setHeader('retry-after', Math.max(1, Math.ceil(limiter.retryAfter(key) / 1000)));
  throw new HttpError(429, message);
}

export function mountEmail(ctx, { hashPassword, meOf }) {
  const { db, router, config } = ctx;
  const mailer = ctx.services.mailer;
  const resendLimit = createLimiter({ windowMs: HOUR, max: RESEND_MAX });
  const forgotLimit = createLimiter({ windowMs: HOUR, max: FORGOT_EMAIL_MAX });

  // Stores a new token for userId and returns the raw value, which is only ever sent by mail.
  const issue = (userId, kind, ms) => {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    tx(db, () => {
      db.prepare('DELETE FROM auth_tokens WHERE expires_at <= ?').run(now);
      if (kind === 'reset') db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND kind = 'reset'").run(userId); // a newer reset link kills older ones
      db.prepare('INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at) VALUES (?,?,?,?)').run(sha256(token), userId, kind, now + ms);
    });
    return token;
  };

  // Returns the user id for a valid token and deletes it, so it works once. Anything else returns null.
  const consume = (token, kind) => {
    if (typeof token !== 'string' || token.length > 100) return null;
    const hash = sha256(token);
    const row = db.prepare('SELECT user_id, expires_at FROM auth_tokens WHERE token_hash = ? AND kind = ?').get(hash, kind);
    if (!row || row.expires_at <= Date.now()) return null;
    db.prepare('DELETE FROM auth_tokens WHERE token_hash = ?').run(hash);
    return row.user_id;
  };

  // Not awaited by callers: the request answers at once, and a failed send is logged without the mail or the address.
  const mail = (to, subject, intro, link) => {
    const text = `${intro}\n\n${link}\n\nIf you didn't ask for this, ignore this email.`;
    const html = `<p>${intro}</p><p><a href="${link}">${link}</a></p><p>If you didn't ask for this, ignore this email.</p>`;
    mailer.send({ to, subject, text, html }).catch((e) => ctx.log('error', `mail "${subject}" not sent: ${e.message}`));
  };

  const sendVerification = (user) => mail(user.email, 'Verify your Kiln email', 'A Kiln account was created with this address. Open this link only if you created it: whoever did can sign in to it.',
    `${config.publicUrl}/#verify=${issue(user.id, 'verify', VERIFY_MS)}`);
  const sendReset = (user) => mail(user.email, 'Reset your Kiln password', 'Open this link to choose a new password for your Kiln account.',
    `${config.publicUrl}/#reset=${issue(user.id, 'reset', RESET_MS)}`);
  const emailVerified = (id) => !!db.prepare('SELECT email_verified FROM users WHERE id = ?').get(id)?.email_verified;

  router.post('/api/auth/verify/send', ({ res, user }) => {
    if (emailVerified(user.id)) throw new HttpError(409, 'Email already verified');
    throttle(res, resendLimit, user.id, 'Too many verification emails. Try again later.');
    sendVerification(user);
    return { ok: true };
  });

  router.post('/api/auth/verify', ({ body }) => {
    const id = tx(db, () => {
      const userId = consume(body.token, 'verify');
      if (!userId) throw new HttpError(400, INVALID_LINK);
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(userId);
      return userId;
    });
    return { ok: true, user: meOf(id) };
  }, { public: true });

  router.post('/api/auth/forgot', ({ res, body }) => {
    const email = str(trim(body.email), 'email', { max: 254 }).toLowerCase();
    throttle(res, forgotLimit, email, 'Too many reset requests for this address. Try again later.');
    const row = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
    if (row) sendReset(row);
    return { ok: true }; // the same answer whether or not the account exists
  }, { public: true, limit: FORGOT_IP });

  router.post('/api/auth/reset', async ({ body }) => {
    // Checked before the token is consumed, so a weak password leaves the link usable.
    const password = str(body.password, 'password', { min: 10, max: 200 });
    const hash = await hashPassword(password);
    tx(db, () => {
      const id = consume(body.token, 'reset');
      if (!id) throw new HttpError(400, INVALID_LINK);
      db.prepare('UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?').run(hash, id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND kind = 'reset'").run(id);
    });
    return { ok: true };
  }, { public: true, limit: RESET_IP });

  return {
    sendVerification,
    close: () => { resendLimit.close(); forgotLimit.close(); },
  };
}
