import './scene.css';
import { remoteSelections, resolveLocks, conflicts, peersList } from './presence-logic.js';

const THROTTLE_MS = 50;
const NOTICE_MS = 2400;
const STRIP_MAX = 4;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const who = (user) => user.name || 'Someone';

// Binds the local scene selection and drag to awareness, and draws other people's selections,
// locks and name tags over the modeler. Returns the host callbacks and dispose().
export function bindScenePresence({ awareness, modeler, host, me, nameOf }) {
  const layer = el('div', 'pres-layer');
  const tagLayer = el('div', 'pres-tags');
  const strip = el('div', 'pres-strip');
  strip.setAttribute('role', 'list');
  strip.setAttribute('aria-label', 'People in this scene');
  const note = el('div', 'pres-notice');
  note.setAttribute('role', 'status');
  layer.append(tagLayer, strip, note);
  host.append(layer);

  let selection = [], dragging = null;
  let lastSent = -Infinity, timer = 0, noticeTimer = 0;
  let peers = [], live = [], sig = '', offFrame;
  const locked = new Map(); // objectId -> user id of the holder

  // Publish at most every THROTTLE_MS, with a trailing send; `now` skips the wait (drag start/end).
  function flush() {
    clearTimeout(timer); timer = 0; lastSent = performance.now();
    awareness.setLocalStateField('scene', { selection, dragging, pointer: null });
  }
  function publish(now = false) {
    const wait = THROTTLE_MS - (performance.now() - lastSent);
    if (now || wait <= 0) flush();
    else timer ||= setTimeout(flush, wait);
  }

  function notice(text) {
    note.textContent = text;
    note.classList.add('on');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => note.classList.remove('on'), NOTICE_MS);
  }

  function chip(p) {
    const c = el('span', 'pres-chip');
    c.setAttribute('role', 'listitem');
    const av = el('span', 'pres-av', who(p.user).charAt(0).toUpperCase());
    av.style.background = p.user.color;
    av.setAttribute('aria-hidden', 'true');
    const txt = el('span', 'pres-txt');
    txt.append(el('b', '', who(p.user)), ` · ${p.activity}`);
    c.append(av, txt);
    return c;
  }

  // Tags start hidden so a frame never shows them at the origin before projection.
  function tag(user) {
    const t = el('div', 'pres-tag');
    t.hidden = true;
    const n = el('span', 'pres-name', who(user));
    n.style.setProperty('--tag', user.color);
    t.append(n);
    return t;
  }

  function render() {
    strip.hidden = !peers.length;
    strip.replaceChildren(...peers.slice(0, STRIP_MAX).map(chip));
    if (peers.length > STRIP_MAX) {
      const more = el('span', 'pres-more', `+${peers.length - STRIP_MAX}`);
      more.setAttribute('role', 'listitem');
      strip.append(more);
    }
    live = peers.filter((p) => p.focusId != null).map((p) => ({ focusId: p.focusId, el: tag(p.user) }));
    tagLayer.replaceChildren(...live.map((t) => t.el));
  }

  // Runs on every awareness change. Reads the live states map, so no copies of it are kept.
  function sync() {
    const all = awareness.getStates();
    const self = awareness.clientID;
    const lost = dragging != null && conflicts(all, self, dragging) ? dragging : null;
    const holder = lost != null ? resolveLocks(all, self).get(lost) : null;
    if (lost != null) dragging = null;

    const locks = resolveLocks(all, self);
    for (const id of locked.keys()) if (!locks.has(id)) { modeler.setLockedBy(id, null); locked.delete(id); }
    for (const [id, { user }] of locks) if (locked.get(id) !== user.id) { modeler.setLockedBy(id, user); locked.set(id, user.id); }

    const others = new Map([...all].filter(([, s]) => s?.user?.id !== me.id));
    modeler.setRemoteSelections(remoteSelections(others, self));
    peers = peersList(others, self, nameOf);
    const next = JSON.stringify(peers);
    if (next !== sig) { sig = next; render(); }

    if (lost != null) {
      notice(`${who(holder.user)} is moving ${nameOf(lost) ?? 'this object'}`);
      publish(true);
    }
  }

  // Each frame: move existing tags with transform only, and hide the ones behind the camera.
  function frame() {
    for (const t of live) {
      const p = modeler.projectToScreen(t.focusId);
      t.el.hidden = !p?.visible;
      if (p?.visible) t.el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    }
  }

  function onSelect(id) { selection = id == null ? [] : [id]; publish(); }
  function onSelection(ids) { selection = [...ids]; publish(); }
  function onDragStart(id) { dragging = id; publish(true); }
  function onDragEnd() { dragging = null; publish(true); }

  function dispose() {
    awareness.off('change', sync);
    offFrame?.();
    clearTimeout(timer); clearTimeout(noticeTimer);
    for (const id of locked.keys()) modeler.setLockedBy(id, null);
    locked.clear();
    modeler.setRemoteSelections(new Map());
    awareness.setLocalStateField('scene', null);
    layer.remove();
  }

  awareness.on('change', sync);
  offFrame = modeler.addFrameListener(frame);
  sync();
  return { onSelect, onSelection, onDragStart, onDragEnd, dispose };
}
