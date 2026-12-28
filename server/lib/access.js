// Auth + role checks shared by every module. Roles: Owner > Admin > Editor > Viewer.
import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from './http.js';

export const ROLES = ['Viewer', 'Editor', 'Admin', 'Owner'];
export const rank = (role) => ROLES.indexOf(role);
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const newId = (prefix = '') => prefix + randomBytes(9).toString('base64url');

const SESSION_MS = 30 * 24 * 3600 * 1000;

// node:sqlite does not cache statements, and preparing costs several times a lookup. These run on every request.
const cache = new WeakMap(); // db -> Map<sql, statement>
const stmt = (db, sql) => {
  let m = cache.get(db);
  if (!m) cache.set(db, (m = new Map()));
  let st = m.get(sql);
  if (!st) m.set(sql, (st = db.prepare(sql)));
  return st;
};

export function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  stmt(db, 'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)').run(sha256(token), userId, now, now + SESSION_MS);
  return token;
}

export function revokeSession(db, token) {
  stmt(db, 'DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

// Returns the public user row for a bearer token, or null.
export function userForToken(db, token) {
  if (!token || typeof token !== 'string') return null;
  const row = stmt(db, `SELECT u.id, u.email, u.name, u.title, u.color FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), Date.now());
  return row ? { ...row } : null;
}

export function roleIn(db, projectId, userId) {
  const r = stmt(db, 'SELECT role FROM members WHERE project_id = ? AND user_id = ?').get(projectId, userId);
  return r?.role ?? null;
}

// Throws 404 when not a member (don't leak project existence), 403 when the role is too low.
export function requireRole(db, projectId, userId, minRole = 'Viewer') {
  const role = roleIn(db, projectId, userId);
  if (!role) throw new HttpError(404, 'Project not found');
  if (rank(role) < rank(minRole)) throw new HttpError(403, `Requires ${minRole} role`);
  return role;
}
