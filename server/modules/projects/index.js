// Module: projects. Projects, members and roles, invites, activity, notifications, presence and bootstrap.
import { randomBytes } from 'node:crypto';
import { HttpError, str } from '../../lib/http.js';
import { tx } from '../../lib/db.js';
import { rank, roleIn, requireRole, sha256, newId } from '../../lib/access.js';
import { setupPresence } from './presence.js';

const DAY = 86400000;
const HOUR = 3600000;
const GRANTABLE = ['Viewer', 'Editor', 'Admin']; // Owner is set only by creating or transferring a project
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ICON_RE = /^[a-z0-9-]{1,40}$/;

const nameOf = (v) => {
  const s = str(v, 'name', { max: 60 });
  if (!NAME_RE.test(s)) throw new HttpError(400, 'name: letters, digits, dot, dash and underscore, starting with a letter or digit');
  return s;
};
const textOf = (v, field, max) => {
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `${field} must be text up to ${max} characters`);
  return v;
};
const iconOf = (v) => {
  const s = textOf(v, 'icon', 40);
  if (!ICON_RE.test(s)) throw new HttpError(400, 'icon must be a lowercase icon name');
  return s;
};
const emailOf = (v) => {
  const s = textOf(v, 'email', 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'email is not valid');
  return s;
};
const intOf = (v, field, min, max) => {
  if (!Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `${field} must be a whole number from ${min} to ${max}`);
  return v;
};
const grantableOf = (v) => {
  if (!GRANTABLE.includes(v)) throw new HttpError(400, 'role must be Viewer, Editor or Admin');
  return v;
};

// Files every new project starts with. Names are validated, so they are safe to interpolate.
const starterFiles = (name, description) => ({
  'README.md': `# ${name}\n\n${description || 'A Kiln project.'}\n`,
  'main.py': 'name = input("What is your name? ") or "world"\nprint(f"Hello, {name}!")\n',
  'index.html': `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>${name}</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <h1>${name}</h1>\n  <button id="hello">Say hello</button>\n  <p id="out"></p>\n  <script src="app.js"></script>\n</body>\n</html>\n`,
  'style.css': 'body {\n  font-family: system-ui, sans-serif;\n  margin: 2rem;\n}\n',
  'app.js': "document.querySelector('#hello').addEventListener('click', () => {\n  document.querySelector('#out').textContent = 'Hello from Kiln!';\n});\n",
});

// Display helpers matching src/data.js: activity time '12:42 PM', notification time '5m'.
const clock = (at) => { const d = new Date(at), h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const ago = (at) => { const m = Math.floor((Date.now() - at) / 60000); return m < 60 ? `${Math.max(m, 1)}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
// A link with no limit stores these sentinels (the columns are NOT NULL) and the API shows null for them.
const NO_LIMIT = 2147483647; // max_uses; far above the 50 an explicit maxUses can ask for
const NO_EXPIRY = 8640000000000000; // expires_at: the largest time a Date holds
const limitOut = (n) => (n === NO_LIMIT ? null : n);
const expiryOut = (t) => (t === NO_EXPIRY ? null : t);
const inviteStatus = (i, now = Date.now()) => (i.revokedAt ? 'revoked' : i.uses >= i.maxUses ? 'used up' : i.expiresAt <= now ? 'expired' : 'active');
const INVITE_CEILING = { Owner: 'Admin', Admin: 'Editor' }; // highest role each inviter can grant
const PERSONAL_SHARE = 'Your personal workspace is just for you. Create a project to work with others.';
const PERSONAL_DELETE = "Your personal workspace can't be deleted.";

export default {
  name: 'projects',
  migrations: [{
    id: 'projects-001',
    sql: `
    CREATE TABLE activity (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      sub TEXT NOT NULL DEFAULT '',
      at INTEGER NOT NULL
    );
    CREATE INDEX activity_project_at ON activity (project_id, at);
    CREATE TABLE notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      icon TEXT NOT NULL DEFAULT 'bell',
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      read_at INTEGER
    );
    CREATE INDEX notifications_user_at ON notifications (user_id, at);
    CREATE TABLE invites (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,   -- sha256 of the token; the raw token is returned once at creation
      role TEXT NOT NULL CHECK (role IN ('Viewer','Editor','Admin')),
      email TEXT NOT NULL DEFAULT '',    -- label only: who the link was meant for
      max_uses INTEGER NOT NULL,
      uses INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );`,
  }, {
    id: 'projects-002',
    sql: `ALTER TABLE notifications ADD COLUMN type TEXT NOT NULL DEFAULT 'info';`, // member, invite, ai, mention, info
  }, {
    // members' PK is (project_id, user_id), which cannot serve "projects of this user"; invites were listed by project with no index.
    id: 'projects-003',
    sql: `CREATE INDEX members_user ON members (user_id);
    CREATE INDEX invites_project_created ON invites (project_id, created_at);`,
  }, {
    // One solo workspace per user. The index is the guard; POST /api/projects/personal is the only writer of personal = 1.
    id: 'projects-004',
    sql: `ALTER TABLE projects ADD COLUMN personal INTEGER NOT NULL DEFAULT 0;
    CREATE UNIQUE INDEX projects_one_personal ON projects (owner_id) WHERE personal = 1;`,
  }],

  init(ctx) {
    const { db, hub, router: r, config } = ctx;
    const presence = setupPresence(ctx);
    const hooks = { memberRemoved: [], projectDeleted: [] };
    // Hooks run after the change is committed; a failing hook is logged, never turned into a failed request.
    const fire = (fns, ...args) => { for (const fn of fns) { try { fn(...args); } catch (e) { ctx.log('error', e); } } };

    const row = (id) => db.prepare('SELECT id, name, description, icon, personal FROM projects WHERE id = ?').get(id);
    const isPersonal = (projectId) => !!db.prepare('SELECT personal FROM projects WHERE id = ?').get(projectId)?.personal;
    const userName = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name ?? '';
    const membersOf = (projectId) => db.prepare('SELECT user_id FROM members WHERE project_id = ? ORDER BY added_at').all(projectId).map((m) => m.user_id);
    const view = (p, role, members = membersOf(p.id)) => ({
      id: p.id, name: p.name, description: p.description, icon: p.icon, role, personal: !!p.personal,
      members,
      online: presence.onlineUsers(p.id).length,
    });
    // Two queries however many projects the user is in: their projects, then every member row of those projects at once.
    const myProjects = (userId) => {
      const projects = db.prepare(`SELECT p.id, p.name, p.description, p.icon, p.personal, m.role FROM projects p
        JOIN members m ON m.project_id = p.id AND m.user_id = ? ORDER BY p.created_at`).all(userId);
      const byProject = new Map();
      const memberRows = db.prepare(`SELECT project_id, user_id FROM members
        WHERE project_id IN (SELECT project_id FROM members WHERE user_id = ?) ORDER BY added_at`).all(userId);
      for (const m of memberRows) {
        if (!byProject.has(m.project_id)) byProject.set(m.project_id, []);
        byProject.get(m.project_id).push(m.user_id);
      }
      return projects.map((p) => view(p, p.role, byProject.get(p.id) ?? []));
    };

    const logActivity = (projectId, userId, text, sub = '') => {
      db.prepare('INSERT INTO activity (project_id, user_id, text, sub, at) VALUES (?,?,?,?,?)').run(projectId, userId, text, sub, Date.now());
    };
    const activityView = (a) => ({ who: a.who, time: clock(a.at), text: a.text, sub: a.sub, at: a.at });
    const notifView = (n) => ({ id: n.id, type: n.type, icon: n.icon, text: n.text, time: ago(n.at), at: n.at, read: n.read_at != null });
    const notify = (userId, { icon = 'bell', text, type = 'info' }) => {
      const at = Date.now(), id = newId('n_');
      db.prepare('INSERT INTO notifications (id, user_id, type, icon, text, at) VALUES (?,?,?,?,?,?)').run(id, userId, type, icon, text, at);
      hub.toUser(userId, { t: 'notification', ...notifView({ id, type, icon, text, at }) });
    };
    // Every role change and removal goes through here, so live document sockets also pick up the new role at once.
    const pushMember = (projectId, userId, role) => {
      ctx.services.sync?.roleChanged?.(projectId, userId);
      hub.publish('project:' + projectId, { t: 'project.member', projectId, userId, role });
    };
    // Every path that adds a member goes through here so the cap holds. Call it inside tx(): a refusal then rolls back the caller's work too.
    const addMember = (projectId, userId, role, at = Date.now()) => {
      if (isPersonal(projectId)) throw new HttpError(403, PERSONAL_SHARE);
      const count = db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(projectId).n;
      if (count >= config.maxMembers) throw new HttpError(409, `This project has reached its ${config.maxMembers}-member limit`);
      db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(projectId, userId, role, at);
    };
    // A link has its creator's authority at redeem time: none once they left or fell below Admin, never above their current ceiling.
    const inviteRole = (inv) => {
      const ceiling = INVITE_CEILING[roleIn(db, inv.projectId, inv.createdBy)];
      if (!ceiling) return null;
      return rank(inv.role) <= rank(ceiling) ? inv.role : ceiling;
    };
    const findInvite = (token) => db.prepare(`SELECT i.id, i.project_id AS projectId, i.role, i.max_uses AS maxUses, i.uses,
      i.expires_at AS expiresAt, i.revoked_at AS revokedAt, i.created_by AS createdBy, p.name AS projectName, u.name AS inviterName
      FROM invites i JOIN projects p ON p.id = i.project_id JOIN users u ON u.id = i.created_by WHERE i.token_hash = ?`).get(sha256(token));

    ctx.services.projects = {
      logActivity, notify, onlineUsers: presence.onlineUsers, addMember,
      onMemberRemoved: (fn) => hooks.memberRemoved.push(fn),
      onProjectDeleted: (fn) => hooks.projectDeleted.push(fn),
    };

    // Projects
    r.get('/api/projects', ({ user }) => myProjects(user.id));

    // The one create path, shared by POST /api/projects and the personal workspace. The row is inserted before the first await,
    // so a call that starts while starter files are still being written already finds it.
    const createProject = async (user, { name, description = '', icon = 'code-xml', personal = 0 }) => {
      const id = newId('p_');
      const at = Date.now();
      tx(db, () => {
        db.prepare('INSERT INTO projects (id, name, description, icon, owner_id, created_at, personal) VALUES (?,?,?,?,?,?,?)').run(id, name, description, icon, user.id, at, personal);
        db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(id, user.id, 'Owner', at);
      });
      for (const [path, content] of Object.entries(starterFiles(name, description))) await ctx.services.sync?.writeFile(id, path, content);
      logActivity(id, user.id, 'Created the project');
      return view(row(id), 'Owner');
    };

    r.post('/api/projects', ({ body, user }) => createProject(user, {
      name: nameOf(body.name),
      description: body.description === undefined ? '' : textOf(body.description, 'description', 500),
      icon: body.icon === undefined ? 'code-xml' : iconOf(body.icon),
    }));

    // Declared before the /api/projects/:id routes for readability; the router matches POST /api/projects/personal only here.
    r.post('/api/projects/personal', ({ user }) => {
      const existing = db.prepare('SELECT id FROM projects WHERE owner_id = ? AND personal = 1').get(user.id);
      if (existing) return view(row(existing.id), 'Owner');
      return createProject(user, { name: 'Personal', personal: 1 });
    });

    r.get('/api/projects/:id', ({ params, user }) => {
      const role = requireRole(db, params.id, user.id, 'Viewer');
      return view(row(params.id), role);
    });

    r.patch('/api/projects/:id', ({ params, body, user }) => {
      const role = requireRole(db, params.id, user.id, 'Admin');
      const name = body.name === undefined ? null : nameOf(body.name);
      const description = body.description === undefined ? null : textOf(body.description, 'description', 500);
      const icon = body.icon === undefined ? null : iconOf(body.icon);
      db.prepare('UPDATE projects SET name = COALESCE(?, name), description = COALESCE(?, description), icon = COALESCE(?, icon) WHERE id = ?').run(name, description, icon, params.id);
      return view(row(params.id), role);
    });

    r.delete('/api/projects/:id', ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Owner');
      if (isPersonal(params.id)) throw new HttpError(403, PERSONAL_DELETE);
      const members = db.prepare('SELECT user_id FROM members WHERE project_id = ?').all(params.id).map((m) => m.user_id);
      const assetIds = db.prepare('SELECT id FROM assets WHERE project_id = ?').all(params.id).map((a) => a.id); // the rows cascade, the files do not
      presence.drop(params.id);
      db.prepare('DELETE FROM projects WHERE id = ?').run(params.id);
      // Everyone who has it open leaves it, as when a member is removed.
      for (const userId of members) hub.toUser(userId, { t: 'project.member', projectId: params.id, userId, role: null, deleted: true });
      for (const userId of members) ctx.services.sync?.disconnectUser?.(params.id, userId);
      fire(hooks.projectDeleted, params.id, assetIds);
      ctx.services.sync?.dropProject?.(params.id); // after the hooks: history must drop its pending versions first
      return { ok: true };
    });

    // Members and roles
    r.get('/api/projects/:id/members', ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Viewer');
      const online = new Set(presence.onlineUsers(params.id));
      return db.prepare(`SELECT u.id, u.name, u.title, u.email, u.color, m.role, m.added_at AS addedAt FROM members m
        JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.added_at`).all(params.id).map((m) => ({ ...m, online: online.has(m.id) }));
    });

    r.patch('/api/projects/:id/members/:userId', ({ params, body, user }) => {
      const caller = requireRole(db, params.id, user.id, 'Admin');
      const current = roleIn(db, params.id, params.userId);
      if (!current) throw new HttpError(404, 'Member not found');
      const role = grantableOf(body.role);
      if (current === 'Owner') throw new HttpError(403, 'The Owner cannot be demoted; transfer ownership instead');
      if ((current === 'Admin' || role === 'Admin') && caller !== 'Owner') throw new HttpError(403, 'Only the Owner grants or removes Admin');
      if (role !== current) {
        const project = row(params.id);
        db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run(role, params.id, params.userId);
        logActivity(params.id, user.id, 'Changed a member role', `${userName(params.userId)}: ${current} to ${role}`);
        notify(params.userId, { icon: 'shield', type: 'member', text: `Your role in ${project.name} is now ${role}` });
        pushMember(params.id, params.userId, role);
        if (rank(role) < rank('Editor')) fire(hooks.memberRemoved, params.id, params.userId); // terminals need Editor
      }
      return { userId: params.userId, role };
    });

    r.delete('/api/projects/:id/members/:userId', ({ params, user }) => {
      const caller = requireRole(db, params.id, user.id, 'Viewer');
      const self = params.userId === user.id;
      if (!self) requireRole(db, params.id, user.id, 'Admin');
      const target = roleIn(db, params.id, params.userId);
      if (!target) throw new HttpError(404, 'Member not found');
      if (target === 'Owner') throw new HttpError(403, self ? 'Transfer ownership before leaving' : 'The Owner cannot be removed');
      if (!self && target === 'Admin' && caller !== 'Owner') throw new HttpError(403, 'Only the Owner removes Admin');
      const project = row(params.id);
      // Open links are the project's, not the member's: any removal turns them all off, in the same transaction as the delete.
      const revoked = tx(db, () => {
        db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(params.id, params.userId);
        const at = Date.now();
        return db.prepare('UPDATE invites SET revoked_at = ? WHERE project_id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses').run(at, params.id, at).changes;
      });
      if (self) logActivity(params.id, user.id, 'Left the project');
      else {
        logActivity(params.id, user.id, 'Removed a member', userName(params.userId));
        notify(params.userId, { icon: 'user-minus', type: 'member', text: `You were removed from ${project.name}` });
      }
      pushMember(params.id, params.userId, null);
      presence.drop(params.id, params.userId);
      ctx.services.sync?.disconnectUser?.(params.id, params.userId);
      ctx.services.chatRealtime?.revoke?.(params.userId, params.id);
      fire(hooks.memberRemoved, params.id, params.userId);
      return { ok: true, revoked }; // revoked: how many open links this removal turned off
    });

    r.post('/api/projects/:id/transfer', ({ params, body, user }) => {
      requireRole(db, params.id, user.id, 'Owner');
      if (isPersonal(params.id)) throw new HttpError(403, PERSONAL_SHARE);
      const userId = str(body.userId, 'userId', { max: 64 });
      if (userId === user.id) throw new HttpError(400, 'You already own this project');
      if (!roleIn(db, params.id, userId)) throw new HttpError(404, 'Member not found');
      tx(db, () => {
        db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run('Admin', params.id, user.id);
        db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run('Owner', params.id, userId);
        db.prepare('UPDATE projects SET owner_id = ? WHERE id = ?').run(userId, params.id);
      });
      logActivity(params.id, user.id, 'Transferred ownership', `to ${userName(userId)}`);
      notify(userId, { icon: 'shield', type: 'member', text: `You are now the Owner of ${row(params.id).name}` });
      pushMember(params.id, user.id, 'Admin');
      pushMember(params.id, userId, 'Owner');
      return { ok: true, owner: userId };
    });

    // Invites. Only sha256(token) is stored; the raw token is returned once, from the create call.
    // 30 invite links an hour per user, whichever project they are for.
    r.post('/api/projects/:id/invites', ({ params, body, user }) => {
      const caller = requireRole(db, params.id, user.id, 'Admin');
      if (isPersonal(params.id)) throw new HttpError(403, PERSONAL_SHARE);
      const role = body.role === undefined ? 'Editor' : grantableOf(body.role);
      if (role === 'Admin' && caller !== 'Owner') throw new HttpError(403, 'Only the Owner invites Admin');
      const email = body.email === undefined ? '' : emailOf(body.email);
      const maxUses = body.maxUses === undefined ? NO_LIMIT : intOf(body.maxUses, 'maxUses', 1, 50);
      const days = body.days === undefined ? null : intOf(body.days, 'days', 1, 30);
      const token = randomBytes(24).toString('base64url');
      const at = Date.now(), expiresAt = days === null ? NO_EXPIRY : at + days * DAY, id = newId('i_');
      db.prepare(`INSERT INTO invites (id, project_id, token_hash, role, email, max_uses, created_by, created_at, expires_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, params.id, sha256(token), role, email, maxUses, user.id, at, expiresAt);
      logActivity(params.id, user.id, 'Created an invite link', `${role}${email ? ' for ' + email : ''}`);
      return { id, role, email, maxUses: limitOut(maxUses), uses: 0, expiresAt: expiryOut(expiresAt), token, url: `${config.publicUrl}/#invite=${token}` };
    }, { limit: { windowMs: HOUR, max: 30, key: 'user' } });

    r.get('/api/projects/:id/invites', ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Admin');
      const now = Date.now();
      return db.prepare(`SELECT i.id, i.role, i.email, i.max_uses AS maxUses, i.uses, i.expires_at AS expiresAt, i.revoked_at AS revokedAt,
        i.created_at AS createdAt, i.created_by AS creator, u.name AS createdBy FROM invites i JOIN users u ON u.id = i.created_by
        WHERE i.project_id = ? ORDER BY i.created_at DESC`).all(params.id)
        .flatMap(({ revokedAt, creator, ...i }) => {
          const role = inviteRole({ projectId: params.id, createdBy: creator, role: i.role });
          if (!role) return [];
          return [{ ...i, role, status: inviteStatus({ revokedAt, uses: i.uses, maxUses: i.maxUses, expiresAt: i.expiresAt }, now), maxUses: limitOut(i.maxUses), expiresAt: expiryOut(i.expiresAt) }]; });
    });

    r.delete('/api/projects/:id/invites/:inviteId', ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Admin');
      const { changes } = db.prepare('UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND project_id = ?').run(Date.now(), params.inviteId, params.id);
      if (!changes) throw new HttpError(404, 'Invite not found');
      return { ok: true };
    });

    r.get('/api/invites/:token', ({ params }) => {
      const inv = findInvite(params.token);
      if (!inv) throw new HttpError(404, 'Invite not found');
      const status = inviteStatus(inv);
      if (status !== 'active') throw new HttpError(410, `This invite is ${status}`);
      const role = inviteRole(inv);
      if (!role) throw new HttpError(410, 'This invite is no longer valid');
      return { projectName: inv.projectName, role, inviter: inv.inviterName };
    }, { public: true });

    r.post('/api/invites/:token/accept', ({ params, user }) => {
      const inv = findInvite(params.token);
      if (!inv) throw new HttpError(404, 'Invite not found');
      if (isPersonal(inv.projectId)) throw new HttpError(403, PERSONAL_SHARE);
      const status = inviteStatus(inv);
      if (status !== 'active') throw new HttpError(410, `This invite is ${status}`);
      const role = inviteRole(inv);
      if (!role) throw new HttpError(410, 'This invite is no longer valid');
      const current = roleIn(db, inv.projectId, user.id);
      if (current && rank(current) >= rank(role)) return { projectId: inv.projectId, role: current };
      const at = Date.now();
      tx(db, () => {
        // Counting the use and adding the member is one transaction, so two accepts cannot both take the last slot.
        // A refused member cap rolls the use back, so the link stays usable once a seat frees up.
        if (!current && !db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ? AND uses < max_uses AND revoked_at IS NULL AND expires_at > ?').run(inv.id, at).changes) {
          throw new HttpError(410, 'This invite is no longer valid');
        }
        if (current) db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run(role, inv.projectId, user.id);
        else addMember(inv.projectId, user.id, role, at);
      });
      logActivity(inv.projectId, user.id, current ? 'Changed a member role' : 'Joined the project', `${user.name}: ${role}`);
      notify(inv.createdBy, { icon: 'user-plus', type: 'invite', text: `${user.name} joined ${inv.projectName} as ${role}` });
      pushMember(inv.projectId, user.id, role);
      return { projectId: inv.projectId, role };
    });

    // Activity and notifications
    r.get('/api/projects/:id/activity', ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Viewer');
      return db.prepare('SELECT user_id AS who, text, sub, at FROM activity WHERE project_id = ? ORDER BY at DESC, rowid DESC LIMIT 50').all(params.id).map(activityView);
    });

    r.get('/api/notifications', ({ user }) => db.prepare('SELECT id, type, icon, text, at, read_at FROM notifications WHERE user_id = ? ORDER BY at DESC, rowid DESC LIMIT 50').all(user.id).map(notifView));

    r.post('/api/notifications/read', ({ body, user }) => {
      const at = Date.now();
      if (body.ids === undefined) db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(at, user.id);
      else {
        if (!Array.isArray(body.ids) || body.ids.length > 200 || !body.ids.every((id) => typeof id === 'string')) throw new HttpError(400, 'ids must be an array of up to 200 ids');
        for (const id of body.ids) db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(at, id, user.id);
      }
      return { ok: true };
    });

    r.delete('/api/notifications', ({ user }) => {
      db.prepare('DELETE FROM notifications WHERE user_id = ?').run(user.id);
      return { ok: true };
    });

    // Everything the signed-in UI needs at start. Shapes follow src/data.js; `project` scopes users' roles and online state.
    r.get('/api/bootstrap', ({ query, user }) => {
      const scope = query.project;
      if (scope) requireRole(db, scope, user.id, 'Viewer');
      const mine = db.prepare('SELECT project_id FROM members WHERE user_id = ?').all(user.id).map((m) => m.project_id);
      const activity = db.prepare('SELECT user_id AS who, text, sub, at FROM activity WHERE project_id IN (SELECT project_id FROM members WHERE user_id = ?) ORDER BY at DESC, rowid DESC LIMIT 20').all(user.id).map(activityView);
      const onlineIds = new Set(scope ? presence.onlineUsers(scope) : mine.flatMap((pid) => presence.onlineUsers(pid)));
      const users = {};
      const show = (u) => (users[u.id] ??= { id: u.id, name: u.name, title: u.title, email: u.email, color: u.color, role: null, online: onlineIds.has(u.id) });
      const rows = db.prepare(`SELECT u.id, u.name, u.title, u.email, u.color, m.project_id, m.role FROM members m
        JOIN users u ON u.id = m.user_id WHERE m.project_id IN (SELECT project_id FROM members WHERE user_id = ?)`).all(user.id);
      for (const m of rows) {
        const u = show(m);
        if (scope) { if (m.project_id === scope) u.role = m.role; }
        else if (!u.role || rank(m.role) > rank(u.role)) u.role = m.role;
      }
      show(user);
      const authors = [...new Set(activity.map((a) => a.who))].filter((id) => !users[id]);
      if (authors.length) {
        const marks = authors.map(() => '?').join(',');
        for (const u of db.prepare(`SELECT id, name, title, '' AS email, color FROM users WHERE id IN (${marks})`).all(...authors)) show(u); // former members: name only
      }
      const projects = myProjects(user.id).map(({ description, ...p }) => ({ ...p, desc: description }));
      const notifications = db.prepare('SELECT id, type, icon, text, at, read_at FROM notifications WHERE user_id = ? ORDER BY at DESC, rowid DESC LIMIT 20').all(user.id).map(notifView);
      return { me: user.id, users, projects, activity, teams: [], notifications };
    });
  },
};
