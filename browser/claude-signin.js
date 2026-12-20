// The app is private to one Claude account, so that account is the sign-in: no email, password, Google or GitHub.
// Google/GitHub OAuth can't work here (no server address they can send the browser back to).
import { createSession, newId } from '../server/lib/access.js';

const PALETTE = ['#F97316', '#A78BFA', '#34D399', '#F472B6', '#60A5FA', '#FBBF24', '#22D3EE', '#F87171'];

// Returns a session token for the viewer's Kiln account (made on first use), or null when the Claude identity is unavailable.
export async function claudeSignIn(db) {
  const user = await window.claude?.use?.('user');
  if (!user) return null;
  const id = await user.id();
  if (!id) return null;
  const me = await user.me().catch(() => null);
  const ident = db.prepare("SELECT user_id FROM oauth_identities WHERE provider = 'claude' AND subject = ?").get(id);
  let userId = ident?.user_id;
  if (!userId) {
    const email = /^[^\s@]+@[^\s@]+$/.test(me?.email ?? '') ? me.email.toLowerCase() : `${id.replace(/[^\w.-]/g, '')}@claude.local`;
    // A local account with the same address is this person's own (the whole database is private to them).
    userId = db.prepare('SELECT id FROM users WHERE email = ?').get(email)?.id;
    if (!userId) {
      userId = newId('u_');
      db.prepare('INSERT INTO users (id, email, name, title, color, password_hash, created_at) VALUES (?,?,?,?,?,NULL,?)')
        .run(userId, email, String(me?.name || email.split('@')[0]).slice(0, 80), '', PALETTE[Math.floor(Math.random() * PALETTE.length)], Date.now());
    }
    db.prepare("INSERT INTO oauth_identities (provider, subject, user_id, created_at) VALUES ('claude', ?, ?, ?)").run(id, userId, Date.now());
  }
  return createSession(db, userId);
}
