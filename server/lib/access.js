// Auth + role checks shared by every module. Roles: Owner > Admin > Editor > Viewer.
import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from './http.js';

const HOST_CODE_DENIED = 'This computer runs project code without isolation, so only this computer\'s account can run programs or use a terminal here.';

export const ROLES = ['Viewer', 'Editor', 'Admin', 'Owner'];
export const rank = (role) => ROLES.indexOf(role);
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const newId = (prefix = '') => prefix + randomBytes(9).toString('base64url');

const SESSION_MS = 30 * 24 * 3600 * 1000;

export function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)').run(sha256(token), userId, now, now + SESSION_MS);
  return token;
}

export function revokeSession(db, token) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

// Returns the public user row for a bearer token, or null.
export function userForToken(db, token) {
  if (!token || typeof token !== 'string') return null;
  const row = db.prepare(`SELECT u.id, u.email, u.name, u.title, u.color FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), Date.now());
  return row ? { ...row } : null;
}

export function roleIn(db, projectId, userId) {
  const r = db.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?').get(projectId, userId);
  return r?.role ?? null;
}

// The first account created on this database. Desktop local mode treats that account as the computer's own user.
export function hostAccountId(db) {
  return db.prepare('SELECT id FROM users ORDER BY created_at ASC, rowid ASC LIMIT 1').get()?.id ?? null;
}

// Process sandbox: only the computer's first account may run host code. Docker isolation skips this.
export function refuseUnisolatedHostCode(ctx, userId) {
  if (ctx.config.sandbox === 'docker' || !ctx.config.soloHostRuns) return;
  if (hostAccountId(ctx.db) !== userId) throw new HttpError(403, HOST_CODE_DENIED);
}

// Throws 404 when not a member (don't leak project existence), 403 when the role is too low.
export function requireRole(db, projectId, userId, minRole = 'Viewer') {
  const role = roleIn(db, projectId, userId);
  if (!role) throw new HttpError(404, 'Project not found');
  if (rank(role) < rank(minRole)) throw new HttpError(403, `Requires ${minRole} role`);
  return role;
}
