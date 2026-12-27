// Binds a Monaco editor to one file's Y.Text with y-monaco, and draws remote cursors (selection, caret, name label).
// Usage: one binding per editor. Destroy it BEFORE switching the model, so decorations are cleared from the old file:
//   binding?.destroy();
//   editor.setModel(model);
//   binding = bindEditor(editor, model, filesMap(doc).get(path), awareness);
import * as Y from 'yjs';
import { MonacoBinding } from 'y-monaco';
import { mixedEolFixes } from './eol.js';
import './sync.css';

const TYPING_MS = 2000;
const FALLBACK_COLOR = '#94A3B8';

const live = new Set(); // bindings whose rules are in the one <style> element we manage
let styleEl = null;

// Awareness data comes from other clients, so colours and names are checked before they reach CSS.
const cssColor = (c) => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : FALLBACK_COLOR);
const cssString = (s) => `"${String(s ?? '').replace(/["\\\r\n]/g, ' ').slice(0, 40)}"`;

function rulesFor(awareness) {
  let css = '';
  for (const [id, state] of awareness.getStates()) {
    if (id === awareness.clientID || !state?.user) continue;
    const color = cssColor(state.user.color);
    css += `.yRemoteSelection-${id}{background:${color}40}` + // 25% alpha
      `.yRemoteSelectionHead-${id}{--kiln-c:${color};--kiln-name:${cssString(state.user.name)}}` +
      `.yRemoteSelectionHead-${id}:hover::after,.kiln-typing-${id} .yRemoteSelectionHead-${id}::after{display:block}`;
  }
  return css;
}

function flush() {
  styleEl ??= Object.assign(document.createElement('style'), { id: 'kiln-remote-cursors' });
  if (!styleEl.isConnected) document.head.append(styleEl);
  const css = [...live].map((b) => b()).join('');
  if (styleEl.textContent !== css) styleEl.textContent = css;
}

// Monaco's own undo stack replays offsets that remote edits have since moved, which corrupts the shared text. So undo and
// redo go through Yjs, which reverts only this client's edits. One manager per model, so it survives switching tabs.
const undos = new WeakMap(); // model -> Y.UndoManager
function sharedUndo(model, ytext) {
  let um = undos.get(model);
  if (um) return um;
  um = new Y.UndoManager(ytext, { trackedOrigins: new Set() });
  undos.set(model, um);
  model.undo = () => { um.undo(); };
  model.redo = () => { um.redo(); };
  model.canUndo = () => um.canUndo();
  model.canRedo = () => um.canRedo();
  model.onWillDispose(() => um.destroy());
  return um;
}

export function bindEditor(editor, model, ytext, awareness) {
  const doc = ytext.doc;
  const dom = editor.getDomNode();
  const disposables = [];
  let decorations = [];
  // y-monaco does not keep its cursor listener's disposable or the decoration ids, so the editor is wrapped to track both.
  const tracked = new Proxy(editor, {
    get(target, key) {
      if (key === 'onDidChangeCursorSelection') return (fn) => { const d = target.onDidChangeCursorSelection(fn); disposables.push(d); return d; };
      if (key === 'deltaDecorations') return (oldIds, next) => (decorations = target.deltaDecorations(oldIds, next));
      const v = Reflect.get(target, key, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const readOnly = () => editor.getRawOptions().readOnly === true;
  // Monaco holds one line ending per file. Mixed text would shift every offset after it, so it becomes LF.
  const fixEol = () => {
    const fixes = readOnly() ? [] : mixedEolFixes(ytext.toString());
    if (fixes.length) doc.transact(() => { for (const { at, del, ins } of fixes) { ytext.delete(at, del); if (ins) ytext.insert(at, ins); } }, 'eol');
  };
  fixEol();
  // Text without a line break gets the OS default (CRLF on Windows), which would differ between collaborators.
  if (!/[\r\n]/.test(ytext.toString())) model.setEOL(0 /* LF */);
  const binding = new MonacoBinding(ytext, model, new Set([tracked]), awareness);
  let bound = true;
  const um = sharedUndo(model, ytext);
  um.addTrackedOrigin(binding);
  // Undo moves the caret to what changed, as Monaco does.
  const onPopped = ({ changedParentTypes }) => {
    if (editor.getModel() !== model) return;
    const delta = changedParentTypes.get(ytext)?.at(-1)?.delta ?? [];
    let at = 0;
    for (const op of delta) { if (op.retain) at += op.retain; else { at += op.insert?.length ?? 0; break; } }
    const pos = model.getPositionAt(at);
    editor.setPosition(pos); editor.revealPositionInCenterIfOutsideViewport(pos);
  };
  um.on('stack-item-popped', onPopped);
  // A remote edit can bring other line endings (a restore, a GitHub pull, a Windows teammate). Then the lengths differ, and
  // the model is reloaded from the shared text. In a microtask, because this runs inside Yjs's own event.
  let resyncing = false;
  const resync = () => {
    resyncing = false;
    if (!bound || model.isDisposed() || model.getValueLength() === ytext.length) return;
    const view = editor.getModel() === model ? editor.saveViewState() : null;
    binding.mux(() => { fixEol(); model.setValue(ytext.toString()); });
    if (view) editor.restoreViewState(view);
  };

  // Name label shows for 2 s after a remote client changes this file.
  const timers = new Map();
  const flashTyping = (client) => {
    dom.classList.add(`kiln-typing-${client}`);
    clearTimeout(timers.get(client));
    timers.set(client, setTimeout(() => { dom.classList.remove(`kiln-typing-${client}`); timers.delete(client); }, TYPING_MS));
  };
  const onText = ({ transaction: { beforeState, afterState } }) => {
    if (!resyncing && model.getValueLength() !== ytext.length) { resyncing = true; queueMicrotask(resync); }
    for (const [client, clock] of afterState) if (client !== doc.clientID && clock > (beforeState.get(client) ?? 0)) flashTyping(client);
  };
  ytext.observe(onText);

  const rules = () => rulesFor(awareness);
  live.add(rules);
  awareness.on('change', flush);
  flush();

  return {
    destroy() {
      bound = false;
      um.off('stack-item-popped', onPopped); um.removeTrackedOrigin(binding);
      binding.destroy();
      awareness.off('change', flush);
      ytext.unobserve(onText);
      for (const d of disposables) d.dispose();
      editor.deltaDecorations(decorations, []);
      for (const [client, t] of timers) { clearTimeout(t); dom.classList.remove(`kiln-typing-${client}`); }
      timers.clear();
      awareness.setLocalStateField('selection', null);
      live.delete(rules);
      flush();
    },
  };
}
