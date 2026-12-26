// The browser build has no outbound mail, so the signed-in local account is treated as verified.
// Other rows stay untouched: a blanket UPDATE would mark every account verified, including ones that
// later share this database.
export function markVerifiedUser(raw, userId) {
  if (!userId || typeof userId !== 'string') return 0;
  raw.run('UPDATE users SET email_verified = 1 WHERE id = ? AND email_verified = 0', [userId]);
  return 1;
}

export function userIdForToken(db, token, sha256) {
  if (!token || typeof token !== 'string') return null;
  return db.prepare('SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?').get(sha256(token), Date.now())?.user_id ?? null;
}
