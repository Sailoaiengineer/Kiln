// Core tables every module may reference. Owned by the foundation; extend via new migrations in your module.
export const coreMigrations = [{
  id: 'core-001',
  sql: `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#F97316',
    password_hash TEXT,            -- null for OAuth-only accounts
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,   -- sha256 of the bearer token; the raw token is never stored
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT 'code-xml',
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('Owner','Admin','Editor','Viewer')),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );`,
}, {
  id: 'core-002',
  sql: 'CREATE INDEX sessions_user ON sessions (user_id); CREATE INDEX sessions_expiry ON sessions (expires_at);',
}];
