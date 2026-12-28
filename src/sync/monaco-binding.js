// Binds a Monaco editor to one file's Y.Text with y-monaco, and draws remote cursors (selection, caret, name label).
// Usage: one binding per editor. Destroy it BEFORE switching the model, so decorations are cleared from the old file:
//   binding?.destroy();
//   editor.setModel(model);
//   binding = bindEditor(editor, model, filesMap(doc).get(path), awareness);
import { MonacoBinding } from 'y-monaco';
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

// Monaco gives every line the same ending, so a file that mixes CRLF with others would put each edit at the wrong offset.
// Only deletes, so two people opening the file at once end up with the same text.
function evenLineEndings(ytext) {
  const text = ytext.toString();
  if (!text.includes('\r\n') || !/(?<!\r)\n|\r(?!\n)/.test(text)) return;
  ytext.doc.transact(() => { for (let i = text.lastIndexOf('\r\n'); i >= 0; i = i ? text.lastIndexOf('\r\n', i - 1) : -1) ytext.delete(i, 1); });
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
  if (!editor.getRawOptions().readOnly) evenLineEndings(ytext);
  const binding = new MonacoBinding(ytext, model, new Set([tracked]), awareness);

  // Name label shows for 2 s after a remote client changes this file.
  const timers = new Map();
  const flashTyping = (client) => {
    dom.classList.add(`kiln-typing-${client}`);
    clearTimeout(timers.get(client));
    timers.set(client, setTimeout(() => { dom.classList.remove(`kiln-typing-${client}`); timers.delete(client); }, TYPING_MS));
  };
  const onText = ({ transaction: { beforeState, afterState } }) => {
    for (const [client, clock] of afterState) if (client !== doc.clientID && clock > (beforeState.get(client) ?? 0)) flashTyping(client);
  };
  ytext.observe(onText);

  const rules = () => rulesFor(awareness);
  live.add(rules);
  awareness.on('change', flush);
  flush();

  return {
    destroy() {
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
