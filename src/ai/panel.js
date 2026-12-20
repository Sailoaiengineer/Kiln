// Shared AI thread: the project's team conversation with Kiln AI. Messages live in the project Y.Doc (array 'ai'),
// the busy marker in 'aiState', and edit proposals in 'aiEdits' (see edits-yjs.js). Only the member who asked
// streams the answer; everyone else sees the thread update when it lands.
import './ai.css';
import { icon } from '../icons.js';
import { renderMarkdown, esc } from './markdown.js';
import { streamChat } from './stream.js';
import { EDIT_INSTRUCTIONS, stripEdits, parseEdits, parseStreamingEdit } from './edits.js';
import { modelLabel } from './model-catalog.js';
import { proposeEdits, applyProposal, rejectProposal, listProposals, observeProposals } from './edits-yjs.js';
import {
  CONTEXT_MAX_FILES, CONTEXT_MAX_CHARS, BUSY_STALE_MS, STATUS_LABEL, newId, initials, fileName, toHistory, fitToBudget,
  canAttach, systemPrompt, summarizeBlocks, proposalsByMsg, relTime, busyOf, meterView, blockedReason, nearBottom,
} from './panel-model.js';

const MAX_TOKENS = 4096;
const COLOR = /^#[0-9a-f]{3,8}$/i;
const frame = (fn) => (globalThis.requestAnimationFrame ? requestAnimationFrame(fn) : setTimeout(fn, 16));
const cancelFrame = (id) => (globalThis.cancelAnimationFrame ? cancelAnimationFrame(id) : clearTimeout(id));
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmt = (n) => Math.round(n).toLocaleString();
const dots = () => '<span class="thinking" aria-hidden="true"><i></i><i></i><i></i></span>';
const withCaret = (html) => (html.endsWith('</p>')
  ? `${html.slice(0, -4)}<span class="ai-caret" aria-hidden="true"></span></p>`
  : `${html}<span class="ai-caret" aria-hidden="true"></span>`);
const streamBody = (text) => (text ? withCaret(renderMarkdown(text)) : `<div class="thinking" aria-label="Thinking"><i></i><i></i><i></i></div>`);
const lineHtml = (l) => {
  if (l.op === '…') return '<span class="ai-ln sep">…</span>';
  const cls = l.op === '+' ? ' add' : l.op === '-' ? ' del' : '';
  const mark = l.op === '+' ? '+' : l.op === '-' ? '-' : ' ';
  return `<span class="ai-ln${cls}">${mark} ${esc(l.text)}</span>`;
};
const keyOf = (n) => [n.dataset.act, n.dataset.id, n.dataset.path].join('|');
const EMPTY = '<div class="empty">'
  + `${icon('sparkles', 24)}<div class="title">Ask Kiln AI</div>`
  + '<div>Questions and answers here are visible to everyone in the project.</div></div>';

// Mounts the thread into `host`. ctx: { doc, me: { id, name }, userOf(id) -> { name, color }, canEdit, sources,
// models, sourceId, model, onSourceChange(id), onModelChange(id), activeFile, listFiles(), getFile(path), openFile(path),
// projectName, toast(msg, icon), refreshSources(), compact }. Returns { update(partialCtx), dispose() }.
export function renderAiThread(host, ctx) {
  let c = normalize(ctx);
  const local = { includeActive: true, attached: [], picker: false };
  let stream = null; // { text, ac, frame, model, startedAt } while this panel is answering
  let disposed = false;
  let focusPid = null;
  let firstPaint = true;
  let unbindFn = null;
  let staleTimer = 0;
  let listed = new Set();

  const root = document.createElement('section');
  root.className = `thread ai-thread${c.compact ? ' compact' : ''}`;
  root.setAttribute('aria-label', 'Shared AI');
  // Messages scroll above a VS Code-style input box: context chips on top, the prompt, then a bottom row with
  // the key and model pickers, the mode label and send.
  root.innerHTML = `
    <div class="msgs ai-log" data-r="log" role="log" aria-label="Shared AI thread"></div>
    <div class="ai-status" data-r="status"></div>
    <div class="ai-dock">
      <div class="ai-picker" data-r="picker" role="dialog" aria-label="Add files to context" hidden>
        <input class="input" data-r="q" type="search" placeholder="Search project files" aria-label="Search project files" autocomplete="off">
        <div class="ai-pick-list" data-r="list"></div>
        <div class="ai-pick-note" data-r="pnote"></div>
      </div>
      <form class="composer ai-box ai-composer" data-r="form">
        <div class="chips ai-ctx" data-r="ctx"></div>
        <textarea rows="1" data-r="ta" aria-label="Prompt Kiln AI" placeholder="Ask Kiln AI or type / for commands"></textarea>
        <div class="ai-bar">
          <div class="ai-foot" data-r="head"></div>
          <span class="ai-mode">Agent</span>
          <button class="ai-send" data-r="send" type="submit"></button>
        </div>
      </form>
      <div class="ai-note" data-r="note"></div>
    </div>`;
  const el = {};
  root.querySelectorAll('[data-r]').forEach((n) => { el[n.dataset.r] = n; });
  host.appendChild(root);

  const nameOf = (id) => c.userOf?.(id)?.name || 'Former member';
  const colorOf = (id) => {
    const col = c.userOf?.(id)?.color;
    return COLOR.test(col ?? '') ? col : '#64748B';
  };
  const avatar = (id) => `<span class="av" style="background:${colorOf(id)}" aria-hidden="true">${esc(initials(nameOf(id)))}</span>`;
  const whenOf = (m) => (m.at ? clock(m.at) : (m.time ?? ''));
  const source = () => c.sources.find((s) => s.id === c.sourceId) ?? null;
  const listFiles = () => c.listFiles?.() ?? [];
  const busyNow = () => {
    const st = c.doc.getMap('aiState');
    return busyOf({ busyBy: st.get('busyBy'), since: st.get('since') }, { meId: c.me.id, now: Date.now(), staleMs: BUSY_STALE_MS });
  };

  // Context entries: the active file (when included) and the attached files, read now.
  function ctxEntries() {
    const out = [];
    const seen = new Set();
    const add = (path, kind) => {
      if (!path || seen.has(path)) return;
      const text = c.getFile?.(path);
      if (typeof text !== 'string') return;
      seen.add(path);
      out.push({ path, text, kind });
    };
    if (c.activeFile && local.includeActive) add(c.activeFile, 'active');
    for (const p of local.attached) add(p, 'attached');
    return out;
  }
  function ctxPlan() {
    const entries = ctxEntries();
    const plan = fitToBudget(entries);
    return { entries, files: plan.files, chars: plan.chars, count: entries.length };
  }

  // ---------- Rendering ----------
  function render() {
    renderHead();
    renderCtx();
    if (local.picker) renderPicker();
    renderLog();
    renderStatus();
    renderComposer();
  }

  // Bottom row of the input: whose key is used and which model answers. The cap is shown under the box (renderComposer).
  function renderHead() {
    const s = source();
    const models = c.models.filter((m) => !s || m.provider === s.provider);
    el.head.innerHTML = `<label class="ai-pick">${icon('key-round', 12, 'faint')}`
      + `<select data-act="ai-src" aria-label="AI source"${c.sources.length ? '' : ' disabled'}>`
      + (c.sources.length
        ? c.sources.map((x) => `<option value="${esc(x.id)}" ${x.id === c.sourceId ? 'selected' : ''}>${esc(x.ownerName ? `${x.ownerName}’s key · ${x.label}` : `Your key · ${x.label}`)}</option>`).join('')
        : '<option value="">No AI source yet</option>')
      + '</select></label>'
      + `<label class="ai-pick ai-pick-model"><select data-act="ai-model" aria-label="Model"${s ? '' : ' disabled'}>`
      + models.map((m) => `<option value="${esc(m.id)}" title="${esc(modelLabel(m))}" ${m.id === c.model ? 'selected' : ''}>${esc(m.id)}</option>`).join('')
      + '</select></label>';
  }

  function renderCtx() {
    const plan = ctxPlan();
    const items = [];
    if (c.activeFile) {
      items.push(`<button type="button" class="chip${local.includeActive ? ' on' : ''}" data-act="ctx-active" aria-pressed="${local.includeActive}" title="${esc(c.activeFile)}">${icon('file-code', 12)}<span>${esc(fileName(c.activeFile))}</span></button>`);
    }
    for (const p of local.attached) {
      items.push(`<span class="chip on ai-chip-file" title="${esc(p)}">${icon('file-text', 12)}<span>${esc(fileName(p))}</span>`
        + `<button type="button" class="ai-x" data-act="ctx-remove" data-path="${esc(p)}" aria-label="Remove ${esc(p)} from context">${icon('x', 12)}</button></span>`);
    }
    const full = plan.count >= CONTEXT_MAX_FILES || plan.chars >= CONTEXT_MAX_CHARS;
    items.push(`<button type="button" class="chip" data-act="ctx-add" aria-haspopup="dialog" aria-expanded="${local.picker}"${full ? ' disabled title="Context is full"' : ''}>${icon('plus', 12)}<span>Add files</span></button>`);
    const warn = plan.chars >= CONTEXT_MAX_CHARS * 0.8 ? ' warn' : '';
    items.push(`<span class="ai-count${warn}" aria-live="polite">${fmt(plan.chars)} / ${fmt(CONTEXT_MAX_CHARS)} chars · ${plan.count} of ${CONTEXT_MAX_FILES} files</span>`);
    el.ctx.innerHTML = items.join('');
  }

  function renderPicker() {
    const q = el.q.value.trim().toLowerCase();
    const plan = ctxPlan();
    const taken = new Set(plan.entries.map((e) => e.path));
    const all = listFiles().filter((p) => !taken.has(p) && (!q || p.toLowerCase().includes(q)));
    const shown = all.slice(0, 50);
    const state = { count: plan.count, chars: plan.chars };
    el.list.innerHTML = shown.length
      ? shown.map((p) => {
        const size = (c.getFile?.(p) ?? '').length;
        const fit = canAttach(state, size);
        const why = fit.ok ? `${fmt(size)} chars` : fit.reason === 'max-files' ? `Limit: ${CONTEXT_MAX_FILES} files` : `Over ${fmt(CONTEXT_MAX_CHARS)} characters`;
        return `<button type="button" class="ai-pick-row" data-act="pick" data-path="${esc(p)}"${fit.ok ? '' : ' disabled'}>`
          + `<span class="mono">${esc(p)}</span><span class="faint">${why}</span></button>`;
      }).join('')
      : '<div class="ai-pick-empty">No files match.</div>';
    el.pnote.textContent = all.length > shown.length ? `${all.length - shown.length} more. Refine the search to see them.` : '';
  }

  function setPicker(open, returnFocus = false) {
    local.picker = open;
    el.picker.hidden = !open;
    const add = el.ctx.querySelector('[data-act="ctx-add"]');
    add?.setAttribute('aria-expanded', String(open));
    if (open) {
      document.addEventListener('pointerdown', onOutside, true);
      el.q.value = '';
      renderPicker();
      el.q.focus();
    } else {
      document.removeEventListener('pointerdown', onOutside, true);
      if (returnFocus) add?.focus();
    }
  }
  const onOutside = (e) => {
    if (!el.picker.contains(e.target) && !e.target.closest?.('[data-act="ctx-add"]')) setPicker(false);
  };

  function addFile(path) {
    const plan = ctxPlan();
    const fit = canAttach({ count: plan.count, chars: plan.chars }, (c.getFile?.(path) ?? '').length);
    if (!fit.ok) {
      c.toast?.(fit.reason === 'max-files' ? `Up to ${CONTEXT_MAX_FILES} files can be in context` : `Context is limited to ${fmt(CONTEXT_MAX_CHARS)} characters`, 'triangle-alert');
      return;
    }
    if (!local.attached.includes(path)) local.attached.push(path);
    renderCtx();
    setPicker(false, true);
  }

  function renderLog({ bottom = false } = {}) {
    const near = bottom || firstPaint || nearBottom(el.log);
    const top = el.log.scrollTop;
    const focus = focusedKey();
    const msgs = c.doc.getArray('ai').toArray();
    const props = proposalsByMsg(listProposals(c.doc));
    listed = new Set(listFiles());
    const byKey = new Map();
    const parts = msgs.map((m, i) => {
      if (!m || typeof m !== 'object') return '';
      const key = m.id ?? `i${i}`;
      byKey.set(key, m);
      return m.kind === 'ai' ? aiRow(m, key) : userRow(m, key);
    }).join('');
    el.log.innerHTML = (parts || stream ? parts + (stream ? streamRow() : '') : EMPTY);
    for (const art of el.log.querySelectorAll('[data-key]')) {
      const key = art.dataset.key;
      if (key === 'stream') { mountSlots(art, 'streaming', null); continue; }
      const m = byKey.get(key);
      if (m?.kind === 'ai') mountSlots(art, m.stopped ? 'stopped' : 'done', m.id ? props.get(m.id) : null, m);
    }
    el.log.scrollTop = near ? el.log.scrollHeight : top;
    firstPaint = false;
    restoreFocus(focus);
  }

  function userRow(m, key) {
    const when = whenOf(m);
    return `<article class="ai-m" data-key="${esc(key)}" aria-label="${esc(nameOf(m.who))}, ${esc(when)}">${avatar(m.who)}`
      + `<div class="ai-main"><div class="ai-who"><b>${esc(nameOf(m.who))}</b><time>${esc(when)}</time></div>`
      + `<div class="ai-user">${esc(m.text)}</div></div></article>`;
  }

  function aiRow(m, key) {
    const when = whenOf(m);
    const cost = m.cost != null && Number.isFinite(Number(m.cost)) ? ` · $${Number(m.cost).toFixed(4)}` : '';
    const via = `Answered for ${nameOf(m.via)} · ${m.src ?? ''} · ${m.model ?? ''}${cost}${m.stopped ? ' · stopped' : ''}`;
    return `<article class="ai-m ai" data-key="${esc(key)}" aria-label="Kiln AI, ${esc(when)}">`
      + `<span class="ai-av" aria-hidden="true">${icon('sparkles', 13)}</span>`
      + `<div class="ai-main"><div class="ai-who"><b>Kiln AI</b><time>${esc(when)}</time></div>`
      + `<div class="ai-via">${esc(via)}</div><div class="ai-md">${renderMarkdown(m.text)}</div></div></article>`;
  }

  function streamRow() {
    return `<article class="ai-m ai streaming" data-key="stream" aria-label="Kiln AI is answering">`
      + `<span class="ai-av" aria-hidden="true">${icon('sparkles', 13)}</span>`
      + `<div class="ai-main"><div class="ai-who"><b>Kiln AI</b><time>${clock(stream.startedAt)}</time></div>`
      + `<div class="ai-via">Answering for you · ${esc(stream.model)}</div>`
      + `<div class="ai-md">${streamBody(stream.text)}</div></div></article>`;
  }

  // Fills the edit slots of one message. byPath: path -> [proposal]. The first slot for a path gets that path's card;
  // later slots for the same path are hidden. Edits the parser rejected get a note with the parser's reason.
  function mountSlots(art, state, byPath, m) {
    const body = art.querySelector('.ai-md');
    const slots = body ? [...body.querySelectorAll('.ai-edit-slot')] : [];
    if (!slots.length) return;
    if (state === 'streaming') {
      for (const slot of slots) {
        slot.innerHTML = `<div class="ai-drafting">${icon('pencil', 12)}<span>Drafting an edit to <span class="mono">${esc(slot.dataset.path ?? '')}</span>…</span></div>`;
      }
      return;
    }
    const pool = new Map(byPath ?? []);
    const readErrors = m ? parseEdits(m.text).errors : [];
    const seen = new Set();
    for (const slot of slots) {
      const path = slot.dataset.path ?? '';
      if (seen.has(path)) { slot.hidden = true; continue; }
      seen.add(path);
      const list = pool.get(path) ?? [];
      pool.delete(path);
      if (list.length) {
        slot.innerHTML = list.map(cardHtml).join('');
        continue;
      }
      const why = readErrors.find((e) => e.path === path)?.message;
      const text = state === 'stopped'
        ? 'Not applied: the answer was stopped first.'
        : `Couldn’t read an edit for ${path || 'this file'}${why ? `: ${why}` : '.'} Nothing was proposed.`;
      slot.innerHTML = `<div class="ai-unread">${esc(text)}</div>`;
    }
    const rest = [...pool.values()].flat();
    if (rest.length) body.insertAdjacentHTML('beforeend', rest.map(cardHtml).join(''));
  }

  function cardHtml(p) {
    const blocks = Array.isArray(p.blocks) ? p.blocks : [];
    const { added, removed, lines } = summarizeBlocks(blocks);
    const shown = lines.slice(0, 400);
    const newFile = !listed.has(p.path) && blocks.every((b) => !b?.search);
    const status = STATUS_LABEL[p.status] ? p.status : 'pending';
    const who = nameOf(p.decidedBy);
    const note = status === 'applied' ? `Applied by ${who}${p.at ? ` · ${relTime(p.at)}` : ''}`
      : status === 'rejected' ? `Rejected by ${who}${p.at ? ` · ${relTime(p.at)}` : ''}`
        : status === 'failed' ? (p.reason || 'Could not be applied.')
          : 'Not applied yet.';
    const canAct = c.canEdit && (status === 'pending' || status === 'failed');
    const openable = listed.has(p.path) || status === 'applied';
    const actions = (openable ? `<button type="button" class="ai-link" data-act="open-file" data-path="${esc(p.path)}">Open file</button>` : '')
      + (canAct
        ? `<button type="button" class="btn ghost" data-act="reject" data-id="${esc(p.id)}">Undo</button>`
          + `<button type="button" class="btn primary" data-act="apply" data-id="${esc(p.id)}">${status === 'failed' ? 'Retry' : 'Keep'}</button>`
        : '');
    return `<div class="ai-prop" data-pid="${esc(p.id)}" data-status="${esc(status)}" tabindex="-1">`
      + `<div class="ai-prop-h">${icon('file-code', 12, 'faint')}<span class="ai-prop-path mono" title="${esc(p.path)}">${esc(p.path)}</span>`
      + `${newFile ? '<span class="badge">New file</span>' : ''}`
      + `<span class="ai-add mono">+${added}</span><span class="ai-del mono">-${removed}</span>`
      + `<span class="ai-chip ${esc(status)}">${esc(STATUS_LABEL[status])}</span></div>`
      + `<details class="ai-diff"><summary>Changes</summary><pre class="ai-diff-pre">${shown.map(lineHtml).join('')}`
      + `${lines.length > shown.length ? `<span class="ai-ln sep">… ${lines.length - shown.length} more lines</span>` : ''}</pre></details>`
      + `<div class="ai-prop-f"><span class="ai-prop-note">${esc(note)}</span><span class="ai-prop-acts">${actions}</span></div></div>`;
  }

  function paintStream() {
    if (stream) c.onLiveEdit?.(parseStreamingEdit(stream.text));
    const art = el.log.querySelector('[data-key="stream"]');
    if (!art || !stream) { renderLog(); return; }
    const near = nearBottom(el.log);
    art.querySelector('.ai-md').innerHTML = streamBody(stream.text);
    mountSlots(art, 'streaming', null);
    if (near) el.log.scrollTop = el.log.scrollHeight;
  }

  function focusedKey() {
    const a = document.activeElement;
    return a && el.log.contains(a) && a.dataset.act ? keyOf(a) : null;
  }
  function restoreFocus(key) {
    if (focusPid) {
      const card = el.log.querySelector(`[data-pid="${CSS.escape(focusPid)}"]`);
      focusPid = null;
      card?.focus();
      return;
    }
    if (!key) return;
    [...el.log.querySelectorAll('[data-act]')].find((n) => keyOf(n) === key)?.focus();
  }

  function renderStatus() {
    const b = busyNow();
    el.status.innerHTML = b.other
      ? `<div class="ai-busy" role="status">${dots()}<span>${esc(nameOf(b.by))} is asking Kiln AI…</span></div>`
      : '';
    clearTimeout(staleTimer);
    if (b.other) staleTimer = setTimeout(() => { renderStatus(); renderComposer(); }, b.expiresIn + 50);
  }

  function renderComposer() {
    const s = source();
    const reason = blockedReason({ canEdit: c.canEdit, source: s, capped: meterView(s)?.capped });
    const busy = busyNow();
    el.ta.disabled = !!reason;
    el.ta.placeholder = reason || 'Ask Kiln AI or type / for commands';
    const send = el.send;
    if (stream) {
      send.type = 'button';
      send.dataset.act = 'stop';
      send.className = 'ai-send stop';
      send.setAttribute('aria-label', 'Stop answering');
      send.title = 'Stop (Esc)';
      send.innerHTML = icon('square', 14);
      send.disabled = false;
    } else {
      send.type = 'submit';
      delete send.dataset.act;
      send.className = 'ai-send';
      send.setAttribute('aria-label', 'Send prompt');
      send.title = 'Send (Enter)';
      send.innerHTML = icon('send-horizontal', 16);
      send.disabled = !!reason || busy.other || !el.ta.value.trim();
    }
    const meter = meterView(s);
    el.note.innerHTML = s
      ? `<span>${esc(s.ownerName ? `${s.ownerName}’s key` : 'Your key')}</span>`
        + (meter ? `<span class="mono${meter.warn ? ' warn' : ''}" title="${esc(meter.label)}">${esc(meter.value)}</span>` : '')
        + '<span>Checked files are sent as context. Usage is billed to the key’s owner, within the cap.</span>'
      : '';
  }

  // ---------- Asking ----------
  function ask(raw) {
    const text = String(raw ?? '').trim();
    const s = source();
    if (!text || stream || !c.canEdit || !s || meterView(s)?.capped || busyNow().other) return;
    const doc = c.doc;
    const arr = doc.getArray('ai');
    const st = doc.getMap('aiState');
    const now = Date.now();
    doc.transact(() => {
      arr.push([{ id: newId(), kind: 'user', who: c.me.id, time: clock(now), at: now, text }]);
      st.set('busyBy', c.me.id);
      st.set('since', now);
    });
    const model = c.model;
    const messages = toHistory(arr.toArray(), { nameOf, strip: stripEdits });
    const system = systemPrompt({ projectName: c.projectName, editInstructions: EDIT_INSTRUCTIONS, files: ctxPlan().files });
    stream = { text: '', ac: new AbortController(), frame: 0, model, startedAt: now };
    el.ta.value = '';
    autosize();
    renderLog({ bottom: true });
    renderStatus();
    renderComposer();
    answer(s, model, messages, system);
  }

  async function answer(s, model, messages, system) {
    const cur = stream;
    let done = null;
    let error = null;
    try {
      done = await streamChat(
        { sourceId: s.id, model, messages, system, maxTokens: MAX_TOKENS, stream: true },
        {
          signal: cur.ac.signal,
          onDelta: (t) => {
            cur.text += t;
            if (!cur.frame) {
              cur.frame = frame(() => {
                cur.frame = 0;
                if (stream === cur) paintStream();
              });
            }
          },
        },
      );
    } catch (e) {
      error = e;
    }
    if (cur.frame) cancelFrame(cur.frame);
    if (disposed) return;
    stream = null;
    const text = cur.text.trim();
    if (error) {
      if (error.name !== 'AbortError') c.toast?.(error.message || 'The AI request failed', 'triangle-alert');
      if (text) finishAnswer({ text, s, model, cost: null, stopped: true }); // the provider billed what streamed, so keep it
      else clearBusy();
    } else if (!text) {
      c.toast?.('The model returned no text', 'triangle-alert');
      clearBusy();
    } else {
      finishAnswer({ text, s, model, cost: done?.costUsd ?? null, stopped: false });
      if (s.capUsd && done?.remainingUsd != null && done.remainingUsd / s.capUsd <= 0.2) {
        c.toast?.(`You have $${done.remainingUsd.toFixed(2)} left on this grant this month`, 'triangle-alert');
      }
    }
    c.refreshSources?.();
    renderLog();
    renderStatus();
    renderComposer();
  }

  // Pushes the answer and clears the busy marker in one transaction, so teammates never see a stuck "asking" state.
  // Edit proposals are recorded in the same transaction, unless the answer was stopped early.
  function finishAnswer({ text, s, model, cost, stopped }) {
    const doc = c.doc;
    const now = Date.now();
    const msg = { id: newId(), kind: 'ai', via: c.me.id, src: s.label, model, time: clock(now), at: now, text, cost };
    if (stopped) msg.stopped = true;
    doc.transact(() => {
      doc.getArray('ai').push([msg]);
      clearBusyInTx();
      if (!stopped) {
        try {
          proposeEdits(doc, { msgId: msg.id, by: c.me.id, text });
        } catch (e) {
          console.warn('[kiln ai] could not record edit proposals', e);
        }
      }
    });
  }

  function clearBusyInTx() {
    const st = c.doc.getMap('aiState');
    if (st.get('busyBy') === c.me.id) {
      st.delete('busyBy');
      st.delete('since');
    }
  }
  function clearBusy() {
    c.doc.transact(() => clearBusyInTx());
  }

  function stop() {
    stream?.ac.abort();
  }

  // ---------- Proposals ----------
  async function decide(kind, id) {
    if (!id) return;
    focusPid = id;
    try {
      const res = kind === 'apply' ? await applyProposal(c.doc, id, c.me.id) : await rejectProposal(c.doc, id, c.me.id);
      if (res && res.ok === false) c.toast?.(res.reason || 'Could not update this edit', 'triangle-alert');
      else c.onDecided?.(kind, c.doc.getMap('aiEdits').get(id)?.path);
    } catch (e) {
      c.toast?.(e.message || 'Could not update this edit', 'triangle-alert');
    }
    if (!disposed) renderLog();
  }

  function insertCode(btn) {
    const text = btn.closest('.ai-code')?.querySelector('code')?.textContent ?? '';
    if (!c.insertText) { c.toast?.('Insert is not available here yet. Copy the code instead.', 'info'); return; }
    c.insertText(text);
  }

  async function copyCode(btn) {
    const text = btn.closest('.ai-code')?.querySelector('code')?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      c.toast?.('Copy failed', 'triangle-alert');
      return;
    }
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  }

  // ---------- Composer helpers ----------
  function autosize() {
    el.ta.style.height = 'auto';
    el.ta.style.height = `${Math.min(el.ta.scrollHeight, 140)}px`;
  }

  function onKey(e) {
    if (e.target === el.ta) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        el.form.requestSubmit();
      } else if (e.key === 'Escape' && stream) {
        e.preventDefault();
        stop();
      }
    } else if (e.target === el.q) {
      if (e.key === 'Escape') { e.preventDefault(); setPicker(false, true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); el.list.querySelector('button:not([disabled])')?.focus(); }
    } else if (e.target.closest?.('.ai-pick-list')) {
      if (e.key === 'Escape') { e.preventDefault(); setPicker(false, true); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const rows = [...el.list.querySelectorAll('button:not([disabled])')];
      const i = rows.indexOf(e.target);
      const next = i < 0 ? rows[0] : rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
      (next ?? (e.key === 'ArrowUp' ? el.q : null))?.focus();
    }
  }

  // ---------- Events ----------
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !root.contains(b)) return;
    switch (b.dataset.act) {
      case 'ctx-active':
        local.includeActive = !local.includeActive;
        renderCtx();
        break;
      case 'ctx-remove':
        local.attached = local.attached.filter((p) => p !== b.dataset.path);
        renderCtx();
        el.ctx.querySelector('[data-act="ctx-add"]')?.focus();
        break;
      case 'ctx-add':
        setPicker(!local.picker);
        break;
      case 'pick':
        addFile(b.dataset.path);
        break;
      case 'open-file':
        c.openFile?.(b.dataset.path);
        break;
      case 'apply':
      case 'reject':
        decide(b.dataset.act, b.dataset.id);
        break;
      case 'copy-code':
        copyCode(b);
        break;
      case 'insert-code':
        insertCode(b);
        break;
      case 'stop':
        stop();
        break;
      default:
        break;
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.dataset.act === 'ai-src') c.onSourceChange?.(e.target.value);
    if (e.target.dataset.act === 'ai-model') c.onModelChange?.(e.target.value);
  });
  root.addEventListener('input', (e) => {
    if (e.target === el.ta) { autosize(); renderComposer(); }
    else if (e.target === el.q) renderPicker();
  });
  root.addEventListener('keydown', onKey);
  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    ask(el.ta.value);
  });

  // ---------- Live updates ----------
  function bind() {
    unbind();
    const arr = c.doc.getArray('ai');
    const st = c.doc.getMap('aiState');
    const onArr = () => renderLog();
    const onState = () => { renderStatus(); renderComposer(); };
    arr.observe(onArr);
    st.observe(onState);
    const off = observeProposals(c.doc, () => renderLog());
    unbindFn = () => {
      arr.unobserve(onArr);
      st.unobserve(onState);
      if (typeof off === 'function') off();
    };
  }
  function unbind() {
    unbindFn?.();
    unbindFn = null;
  }

  bind();
  // A busy marker left by this same member (for example after a reload) has no stream behind it: clear it.
  if (c.doc.getMap('aiState').get('busyBy') === c.me.id && !stream) clearBusy();
  render();

  return {
    ask: (text) => ask(text),
    update(next = {}) {
      if (disposed) return;
      const docChanged = next.doc && next.doc !== c.doc;
      c = normalize({ ...c, ...next });
      if (docChanged) bind();
      render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unbind();
      document.removeEventListener('pointerdown', onOutside, true);
      clearTimeout(staleTimer);
      if (stream) {
        const cur = stream;
        stream = null;
        cur.ac.abort();
        clearBusy();
      }
      root.remove();
    },
  };
}

function normalize(x) {
  return {
    sources: [],
    models: [],
    sourceId: null,
    model: null,
    activeFile: null,
    compact: false,
    canEdit: false,
    userOf: () => null,
    ...x,
  };
}
