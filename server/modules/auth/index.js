// Module: auth. Email + password accounts, sessions, rate-limited login, password change, provider discovery.
// GitHub and Google sign-in live in oauth.js.
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, str } from '../../lib/http.js';
import { createSession, newId, revokeSession, sha256 } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { createLimiter } from '../../lib/ratelimit.js';
import { mountOAuth, providerConfigured } from './oauth.js';
import { mountEmail } from './email.js';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEY_LEN = 64;
const PALETTE = ['#F97316', '#A78BFA', '#34D399', '#F472B6', '#60A5FA', '#FBBF24', '#22D3EE', '#F87171'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MINUTE = 60e3;
const USER_COLS = 'id, email, name, title, color';
const INVALID = 'Invalid email or password';
// Per-IP limits go through the router's route option, so they honour trustProxy like every other route.
const LOGIN_IP = { windowMs: 10 * MINUTE, max: 20, key: 'ip' };
const SIGNUP_IP = { windowMs: 60 * MINUTE, max: 5, key: 'ip' };
// Failed attempts per account. Only failures count; a successful login clears the email's count.
const EMAIL_FAILURES = { windowMs: 15 * MINUTE, max: 10 };
const PASSWORD_FAILURES = { windowMs: 15 * MINUTE, max: 5 };
// Desktop app on this computer (config.localSignIn): the one local account, made on first use when the database is empty.
const LOCAL_EMAIL = 'local@kiln.local';

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${key.toString('hex')}`;
}

// Cost parameters come from the stored string, so hashes made with older settings still verify.
export async function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = String(stored ?? '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const key = await scryptAsync(password, Buffer.from(salt, 'hex'), expected.length, { N: +N, r: +r, p: +p });
  return timingSafeEqual(key, expected);
}

// Login for unknown emails and OAuth-only accounts runs a real scrypt check against this, so timing does not reveal which emails exist.
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));
const trim = (v) => (typeof v === 'string' ? v.trim() : v);
const lower = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, title: u.title, color: u.color });
const bearer = (req) => (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null);

// Refuses with 429 while the key has too many recent failures.
function gate(res, failures, key) {
  const ms = failures.retryAfter(key);
  if (!ms) return;
  res.setHeader('retry-after', Math.max(1, Math.ceil(ms / 1000)));
  throw new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(ms / MINUTE)} minutes.`);
}

export default {
  name: 'auth',
  migrations: [{
    id: 'auth-001',
    sql: `CREATE TABLE oauth_identities (
      provider TEXT NOT NULL,
      subject TEXT NOT NULL,          -- the provider's stable account id (GitHub user id, Google sub)
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (provider, subject)
    );`,
  }, {
    id: 'auth-002',
    sql: `ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
      -- Accounts without a password were created by OAuth, and the provider verified their email.
      UPDATE users SET email_verified = 1 WHERE password_hash IS NULL;
      CREATE TABLE auth_tokens (
        token_hash TEXT PRIMARY KEY,    -- sha256 of the emailed token; the raw token is never stored
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
        expires_at INTEGER NOT NULL
      );`,
  }],
  init(ctx) {
    const { db, router, config } = ctx;
    const emailFailures = createLimiter(EMAIL_FAILURES);
    const passwordFailures = createLimiter(PASSWORD_FAILURES);
    // sha256 (hex) of the one-time secret the desktop app may trade for a session, or null. Set by desktop/server-host.js.
    let localClaim = null;
    // Handlers call through this object, so a test can wrap verifyPassword and see every check.
    const services = {
      hashPassword, verifyPassword,
      setLocalClaim: (hash) => { localClaim = hash; },
      close: () => { emailFailures.close(); passwordFailures.close(); mailFlows.close(); },
    };
    ctx.services.auth = services;

    const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    // The account the desktop app's own window opens as: the one it made itself, else the only account there is. The one it made has
    // no password, so it must stay reachable here even when another account is added later. Null: no account yet, or several others.
    const localUserId = () => db.prepare('SELECT id FROM users WHERE email = ? AND password_hash IS NULL').get(LOCAL_EMAIL)?.id
      ?? (userCount() === 1 ? db.prepare('SELECT id FROM users').get().id : null);

    // The signed-in user as the client sees it. /me and /verify answer with this same shape.
    const meOf = (id) => {
      const r = db.prepare('SELECT id, email, name, title, color, password_hash, email_verified FROM users WHERE id = ?').get(id);
      const local = Boolean(config.localSignIn) && localUserId() === r.id;
      return { id: r.id, email: r.email, name: r.name, title: r.title, color: r.color, hasPassword: !!r.password_hash, emailVerified: !!r.email_verified || local, local };
    };
    const mailFlows = mountEmail(ctx, { hashPassword, meOf });

    const insertUser = ({ email, name, passwordHash }) => {
      const user = { id: newId('u_'), email, name, title: '', color: PALETTE[randomInt(PALETTE.length)] };
      try {
        db.prepare('INSERT INTO users (id, email, name, title, color, password_hash, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(user.id, email, name, '', user.color, passwordHash, Date.now());
      } catch (e) {
        if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'An account with this email already exists');
        throw e;
      }
      return user;
    };
    // OAuth sign-in. A stored identity (provider + the provider's account id) always resolves to its account.
    // A provider-verified email links to an OAuth-only account, or to a password account whose own email is verified.
    // An unverified password account may belong to a stranger, so it is never linked: null is returned and the caller refuses.
    const findOrCreateUser = ({ provider, subject, email, name }) => tx(db, () => {
      const linked = db.prepare(`SELECT ${USER_COLS} FROM oauth_identities i JOIN users u ON u.id = i.user_id
        WHERE i.provider = ? AND i.subject = ?`).get(provider, subject);
      if (linked) return linked;
      const row = db.prepare(`SELECT ${USER_COLS}, password_hash, email_verified FROM users WHERE email = ?`).get(email);
      if (row?.password_hash && !row.email_verified) return null;
      const user = row ?? insertUser({ email, name, passwordHash: null });
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(user.id);
      db.prepare('INSERT INTO oauth_identities (provider, subject, user_id, created_at) VALUES (?,?,?,?)').run(provider, subject, user.id, Date.now());
      return user;
    });

    router.post('/api/auth/signup', async ({ body }) => {
      const email = str(trim(body.email), 'email', { max: 254 }).toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, 'email is invalid');
      const name = str(trim(body.name), 'name', { max: 80 });
      const password = str(body.password, 'password', { min: 10, max: 200 });
      const user = insertUser({ email, name, passwordHash: await hashPassword(password) });
      mailFlows.sendVerification(user);
      return { token: createSession(db, user.id), user };
    }, { public: true, limit: SIGNUP_IP });

    router.post('/api/auth/login', async ({ res, body }) => {
      const email = lower(body.email);
      // Over-long input is treated as a wrong password, so the scrypt cost stays bounded.
      const password = typeof body.password === 'string' && body.password.length <= 200 ? body.password : '';
      gate(res, emailFailures, email);
      const row = db.prepare(`SELECT ${USER_COLS}, password_hash FROM users WHERE email = ?`).get(email);
      const ok = (await services.verifyPassword(password, row?.password_hash || DUMMY_HASH)) && Boolean(row?.password_hash);
      if (!ok) { emailFailures.take(email); throw new HttpError(401, INVALID); }
      emailFailures.reset(email);
      return { token: createSession(db, row.id), user: publicUser(row) };
    }, { public: true, limit: LOGIN_IP });

    // The desktop app window trades its one-time secret for a session. A wrong secret does not use up the right one.
    // With several accounts and none made by the app, the claim is refused (409), so the sign-in screen shows.
    router.post('/api/auth/local', ({ body }) => {
      if (!config.localSignIn) throw new HttpError(404, 'Not found');
      const secret = typeof body.secret === 'string' && body.secret.length <= 200 ? body.secret : '';
      const ok = localClaim && secret && timingSafeEqual(Buffer.from(sha256(secret), 'hex'), Buffer.from(localClaim, 'hex'));
      if (!ok) throw new HttpError(401, 'Sign-in secret is wrong or was already used');
      localClaim = null;
      let id = localUserId();
      if (!id && userCount() > 1) throw new HttpError(409, 'This computer has more than one account. Sign in with your email.');
      if (!id) {
        id = tx(db, () => {
          const u = insertUser({ email: LOCAL_EMAIL, name: 'Me', passwordHash: null });
          db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(u.id);
          return u.id;
        });
      }
      return { token: createSession(db, id), user: meOf(id) };
    }, { public: true, limit: LOGIN_IP });

    router.post('/api/auth/logout', ({ req }) => {
      const t = bearer(req);
      if (t) revokeSession(db, t);
      return { ok: true };
    });

    router.get('/api/auth/me', ({ user }) => ({ user: meOf(user.id) }));

    router.patch('/api/auth/me', ({ body, user }) => {
      const name = body.name === undefined ? null : str(trim(body.name), 'name', { max: 80 });
      const title = body.title === undefined ? null : (str(trim(body.title), 'title', { max: 80, optional: true }) ?? '');
      let color = null;
      if (body.color !== undefined) {
        if (typeof body.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(body.color)) throw new HttpError(400, 'color must be #RRGGBB');
        color = body.color.toUpperCase();
      }
      db.prepare('UPDATE users SET name = COALESCE(?, name), title = COALESCE(?, title), color = COALESCE(?, color) WHERE id = ?')
        .run(name, title, color, user.id);
      return { user: db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(user.id) };
    });

    router.post('/api/auth/password', async ({ req, res, body, user }) => {
      const next = str(body.next, 'next', { min: 10, max: 200 });
      gate(res, passwordFailures, user.id);
      const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
      // An OAuth-only account has no password to confirm: the signed-in session is the proof for its first one.
      if (row?.password_hash) {
        const current = str(body.current, 'current', { max: 200 });
        if (!(await services.verifyPassword(current, row.password_hash))) { passwordFailures.take(user.id); throw new HttpError(403, 'Current password is incorrect'); }
        passwordFailures.reset(user.id);
      }
      const hash = await hashPassword(next);
      const t = bearer(req);
      const keep = t ? sha256(t) : ''; // the session making the change stays signed in; every other session is revoked
      tx(db, () => {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, keep);
      });
      return { ok: true };
    });

    router.get('/api/auth/providers', () => ({
      github: providerConfigured(config.github),
      google: providerConfigured(config.google),
      email: true,
    }), { public: true });

    mountOAuth(ctx, { findOrCreateUser });
  },
  close(ctx) { ctx.services.auth?.close?.(); },
};
