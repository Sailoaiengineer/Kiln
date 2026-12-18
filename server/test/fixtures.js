import { createSession, newId } from '../lib/access.js';

export function makeUser(db, name = 'Test User') {
  const id = newId('u_');
  const email = `${id}@test.dev`;
  db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)').run(id, email, name, Date.now());
  return { user: { id, email, name }, token: createSession(db, id) };
}

export function makeProject(db, ownerId, name = 'demo') {
  const id = newId('p_');
  db.prepare('INSERT INTO projects (id, name, owner_id, created_at) VALUES (?,?,?,?)').run(id, name, ownerId, Date.now());
  db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(id, ownerId, 'Owner', Date.now());
  return id;
}

export function addMember(db, projectId, userId, role) {
  db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(projectId, userId, role, Date.now());
}
