// Tables for the GitHub sync module. Migration ids are never edited once shipped.
export const migrations = [{
  id: 'github-001',
  sql: `
  CREATE TABLE github_accounts (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    login TEXT NOT NULL,
    enc_token TEXT NOT NULL,       -- base64(iv | tag | ciphertext), AES-256-GCM under config.secretKey (keyBox)
    scopes TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE github_links (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    owner TEXT NOT NULL CHECK (length(owner) BETWEEN 1 AND 100),
    repo TEXT NOT NULL CHECK (length(repo) BETWEEN 1 AND 100),
    branch TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 255),
    base_sha TEXT NOT NULL CHECK (length(base_sha) = 40),   -- commit the project was last synced with
    linked_by TEXT REFERENCES users(id) ON DELETE SET NULL, -- kept when that user is deleted; the link stays
    linked_at INTEGER NOT NULL
  );
  CREATE TABLE github_base (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 256),
    sha TEXT NOT NULL CHECK (length(sha) = 40),              -- git blob sha of the file at base_sha
    PRIMARY KEY (project_id, path)
  );`,
}];
