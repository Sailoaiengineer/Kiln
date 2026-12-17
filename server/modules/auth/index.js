// Module: auth. Email + password accounts, sessions, rate-limited login, password change, provider discovery.
// GitHub and Google sign-in live in oauth.js.
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, str } from '../../lib/http.js';
import { createSession, newId, revokeSession, sha256 } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { mountOAuth, providerConfigured } from './oauth.js';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEY_LEN = 64;
const PALETTE = ['#F97316', '#A78BFA', '#34D399', '#F472B6', '#60A5FA', '#FBBF24', '#22D3EE', '#F87171'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60e3;
const USER_COLS = 'id, email, name, title, color';
const INVALID = 'Invalid email or password';
const RATE_MSG = 'Too many failed attempts. Try again later.';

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

export default {
  name: 'auth',
  migrations: [],
  init(ctx) {
    const { db, router, config } = ctx;
    ctx.services.auth = { hashPassword, verifyPassword };

    // shortcut: failure counters live in memory per process, so limits reset on restart and are not shared across instances. Move to a shared store before scaling out.
    const failures = new Map(); // key -> { n, reset }
    const retryAfter = (key) => {
      const f = failures.get(key);
      return f && f.n >= MAX_FAILURES && f.reset > Date.now() ? Math.ceil((f.reset - Date.now()) / 1000) : 0;
    };
    const gate = (res, key) => {
      const secs = retryAfter(key);
      if (secs) { res.setHeader('retry-after', secs); throw new HttpError(429, RATE_MSG); }
    };
    const recordFailure = (key) => {
      const now = Date.now();
      if (failures.size > 1000) for (const [k, f] of failures) if (f.reset <= now) failures.delete(k);
      const f = failures.get(key);
      if (f && f.reset > now) f.n++; else failures.set(key, { n: 1, reset: now + WINDOW_MS });
    };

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
    // Used by OAuth: a verified email links to the existing account with that email.
    const findOrCreateUser = ({ email, name }) =>
      db.prepare(`SELECT ${USER_COLS} FROM users WHERE email = ?`).get(email) ?? insertUser({ email, name, passwordHash: null });

    router.post('/api/auth/signup', async ({ body }) => {
      const email = str(trim(body.email), 'email', { max: 254 }).toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, 'email is invalid');
      const name = str(trim(body.name), 'name', { max: 80 });
      const password = str(body.password, 'password', { min: 10, max: 200 });
      const user = insertUser({ email, name, passwordHash: await hashPassword(password) });
      return { token: createSession(db, user.id), user };
    }, { public: true });

    router.post('/api/auth/login', async ({ req, res, body }) => {
      const email = lower(body.email);
      // Over-long input is treated as a wrong password, so the scrypt cost stays bounded.
      const password = typeof body.password === 'string' && body.password.length <= 200 ? body.password : '';
      const key = `${req.socket.remoteAddress}|${email}`;
      gate(res, key);
      const row = db.prepare(`SELECT ${USER_COLS}, password_hash FROM users WHERE email = ?`).get(email);
      const ok = (await verifyPassword(password, row?.password_hash || DUMMY_HASH)) && Boolean(row?.password_hash);
      if (!ok) { recordFailure(key); throw new HttpError(401, INVALID); }
      failures.delete(key);
      return { token: createSession(db, row.id), user: publicUser(row) };
    }, { public: true });

    router.post('/api/auth/logout', ({ req }) => {
      const t = bearer(req);
      if (t) revokeSession(db, t);
      return { ok: true };
    });

    router.get('/api/auth/me', ({ user }) => ({ user }));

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
      const current = str(body.current, 'current', { max: 200 });
      const next = str(body.next, 'next', { min: 10, max: 200 });
      const key = `pw|${user.id}`;
      gate(res, key);
      const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
      if (!(await verifyPassword(current, row?.password_hash))) { recordFailure(key); throw new HttpError(403, 'Current password is incorrect'); }
      failures.delete(key);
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
};
