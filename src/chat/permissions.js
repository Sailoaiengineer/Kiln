// Who may do what in a channel. Mirrors the server rules in server/modules/chat/store.js, so the UI only
// offers actions the server accepts. The server still decides; these only hide what it would refuse.
const ADMIN_ROLES = ['Owner', 'Admin'];

// Name and topic: the creator or a project Admin.
export const canEditChannel = (c, meId, role) => c.kind === 'channel' && (c.createdBy === meId || ADMIN_ROLES.includes(role));

// Private channels have explicit members: the creator or a project Admin adds and removes them.
export const canManageMembers = (c, meId, role) => c.kind === 'channel' && c.isPrivate && (c.createdBy === meId || ADMIN_ROLES.includes(role));

// Any member may leave a channel, except #general, which everyone stays in.
export const canLeaveChannel = (c) => c.kind === 'channel' && !(!c.isPrivate && c.name === 'general');

// Project members who are not in the channel yet, by name.
export function addablePeople(users, c) {
  return Object.entries(users)
    .filter(([id, u]) => u.role && !c.memberIds.includes(id))
    .map(([id, u]) => ({ id, name: u.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
