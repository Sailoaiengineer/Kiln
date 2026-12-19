// Pure rules for shared terminals in the run panel. The server enforces the same rules; these only shape what the UI shows.
export const SHARE_MODES = [
  { id: 'off', label: 'Private' },
  { id: 'view', label: 'Members can watch' },
  { id: 'type', label: 'Editors can type' },
];

const ROLES = ['Viewer', 'Editor', 'Admin', 'Owner'];

// Whether a watcher with this role may type into a terminal shared in this mode.
export const canTypeIn = (mode, role) => mode === 'type' && ROLES.indexOf(role) >= ROLES.indexOf('Editor');

// The label on a watch tab: what the viewer can do there.
export function watchLabel(ownerName, mode, role) {
  return canTypeIn(mode, role) ? `${ownerName} is letting you type` : `Watching ${ownerName}'s terminal`;
}

// Teammates' shared terminals, without the viewer's own, by owner name.
export function teammateTerminals(list, myId) {
  return list
    .filter((t) => t.owner.id !== myId)
    .sort((a, b) => a.owner.name.localeCompare(b.owner.name) || a.termId.localeCompare(b.termId));
}

// "You (owner), Ana" for the people line; the owner is marked.
export function peopleLine(people, myId) {
  return people.map((p) => `${p.id === myId ? 'You' : p.name}${p.owner ? ' (owner)' : ''}`).join(', ');
}
