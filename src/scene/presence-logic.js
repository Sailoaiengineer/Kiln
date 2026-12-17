// Pure presence rules over y-protocols awareness states (Map clientId -> state). No DOM, no Yjs.
// A state carries user { id, name, color } and scene { selection: [ids], dragging: id|null }.

// Remote states that have a user, grouped by user id so one person's tabs merge.
function people(states, myClientId) {
  const out = new Map();
  for (const [clientId, s] of states) {
    if (clientId === myClientId || !s?.user) continue;
    const p = out.get(s.user.id) ?? { user: s.user, ids: new Set(), dragging: null };
    for (const id of s.scene?.selection ?? []) p.ids.add(id);
    p.dragging ??= s.scene?.dragging ?? null;
    out.set(s.user.id, p);
  }
  return out;
}

// userId -> { ids, color, name } for every other user; their tabs' selections are unioned.
export function remoteSelections(states, myClientId) {
  return new Map([...people(states, myClientId)].map(([id, p]) => [id, { ids: [...p.ids], color: p.user.color, name: p.user.name }]));
}

// objectId -> { user, clientId } for objects another client holds. When several clients drag the
// same object, the lowest clientId holds it; everyone else (including the loser) sees a lock.
export function resolveLocks(states, myClientId) {
  const holder = new Map();
  for (const [clientId, s] of states) {
    const dragging = s?.scene?.dragging;
    if (!s?.user || dragging == null) continue;
    const h = holder.get(dragging);
    if (!h || clientId < h.clientId) holder.set(dragging, { clientId, user: s.user });
  }
  const locks = new Map();
  for (const [objectId, h] of holder) if (h.clientId !== myClientId) locks.set(objectId, h);
  return locks;
}

// True when my own drag on myDraggingId lost to another client, so the UI must cancel it.
export function conflicts(states, myClientId, myDraggingId) {
  return myDraggingId != null && resolveLocks(states, myClientId).has(myDraggingId);
}

// One entry per other user: the object they are editing (dragging wins over selection) and a label.
export function peersList(states, myClientId, nameOf) {
  const label = (id) => nameOf(id) ?? 'an object';
  return [...people(states, myClientId).values()].map(({ user, ids, dragging }) => {
    const focusId = dragging ?? [...ids][0] ?? null;
    return {
      user,
      focusId,
      selectionNames: [...ids].map(label),
      activity: focusId == null ? 'Viewing' : `Editing ${label(focusId)}`,
    };
  });
}
