import { filesMap } from '../sync/files.js';
// AI edit proposals in the project Y.Doc.
//   Proposals: doc.getMap('aiEdits'), key = proposal id, value = plain object
//              { id, msgId, path, blocks, status, by, decidedBy, at, reason? }
//              status: 'pending' | 'applied' | 'rejected' | 'failed'. Values are replaced whole on each change.
//   Files:     doc.getMap('files'), path -> Y.Text (same layout as src/sync/files.js).
// Role checks are the caller's job: the UI shows Apply and Reject to Editor+ only, and the server drops Viewer writes.
import * as Y from 'yjs';
import { parseEdits, applyBlocks, editPathError } from './edits.js';

const proposalsOf = (doc) => doc.getMap('aiEdits');

// Records one pending proposal per file in a model reply. Id is `${msgId}:${path}`, so the same reply
// proposed twice (or by two peers) gives one proposal, and an existing proposal keeps its status.
// Returns the stored proposals for the reply's files. Parse errors are not returned: call parseEdits for them.
export function proposeEdits(doc, { msgId, by, text }) {
  if (typeof msgId !== 'string' || msgId === '') throw new Error('msgId is required');
  const { edits } = parseEdits(text);
  const m = proposalsOf(doc);
  const out = [];
  doc.transact(() => {
    for (const e of edits) {
      const id = `${msgId}:${e.path}`;
      const existing = m.get(id);
      if (existing) { out.push(existing); continue; }
      const p = { id, msgId, path: e.path, blocks: e.blocks, status: 'pending', by, decidedBy: null, at: null };
      m.set(id, p);
      out.push(p);
    }
  }, 'ai-propose');
  return out;
}

// True when the file or folder `path` clashes with an existing file: a file at a folder's path, or a file under a file.
function clashes(files, path) {
  for (const k of files.keys()) if (k.startsWith(path + '/') || path.startsWith(k + '/')) return true;
  return false;
}

// Replaces only the span that differs (common prefix and suffix), so edits made elsewhere in the file survive.
function replaceMinimal(yText, from, to) {
  const max = Math.min(from.length, to.length);
  let pre = 0;
  while (pre < max && from.charCodeAt(pre) === to.charCodeAt(pre)) pre++;
  let suf = 0;
  while (suf < max - pre && from.charCodeAt(from.length - 1 - suf) === to.charCodeAt(to.length - 1 - suf)) suf++;
  const del = from.length - pre - suf;
  const ins = to.slice(pre, to.length - suf);
  if (del > 0) yText.delete(pre, del);
  if (ins) yText.insert(pre, ins);
}

const isProposal = (p) => p && typeof p.path === 'string' && Array.isArray(p.blocks)
  && p.blocks.every((b) => b && typeof b.search === 'string' && typeof b.replace === 'string');

// Applies a pending (or previously failed) proposal to the file, reading the file as it is now.
// Success: file changed in one transaction (origin 'ai-edit'), status 'applied'. Failure: file untouched, status 'failed' + reason.
// Applied and rejected proposals return { ok: false, reason: 'already decided' }.
// Semantics: applied once when the peers have synced between decisions, since the second apply then sees 'applied'.
// Two peers that apply before they sync both change the file, and the merge keeps both insertions.
export function applyProposal(doc, id, userId) {
  const m = proposalsOf(doc);
  const p = m.get(id);
  if (!p) return { ok: false, reason: 'no such proposal' };
  if (p.status !== 'pending' && p.status !== 'failed') return { ok: false, reason: 'already decided' };

  const fail = (reason) => {
    doc.transact(() => m.set(id, { ...p, status: 'failed', reason, decidedBy: userId, at: Date.now() }), 'ai-edit');
    return { ok: false, reason };
  };
  if (!isProposal(p)) return fail('malformed proposal');
  const pathErr = editPathError(p.path);
  if (pathErr) return fail(pathErr);

  const files = filesMap(doc);
  const yText = files.get(p.path);
  if (!yText && clashes(files, p.path)) return fail('a file or folder already uses this path');
  const current = yText ? yText.toString() : '';
  const r = applyBlocks(current, p.blocks);
  if (!r.ok) return fail(r.blockIndex >= 0 ? `block ${r.blockIndex + 1}: ${r.reason}` : r.reason);

  doc.transact(() => {
    if (yText) replaceMinimal(yText, current, r.text);
    else files.set(p.path, new Y.Text(r.text));
    const next = { ...p, status: 'applied', decidedBy: userId, at: Date.now() };
    delete next.reason;
    m.set(id, next);
  }, 'ai-edit');
  return { ok: true };
}

// Marks a pending or failed proposal rejected. The file is not touched.
export function rejectProposal(doc, id, userId) {
  const m = proposalsOf(doc);
  const p = m.get(id);
  if (!p) return { ok: false, reason: 'no such proposal' };
  if (p.status !== 'pending' && p.status !== 'failed') return { ok: false, reason: 'already decided' };
  doc.transact(() => {
    const next = { ...p, status: 'rejected', decidedBy: userId, at: Date.now() };
    delete next.reason;
    m.set(id, next);
  }, 'ai-edit');
  return { ok: true };
}

// All proposals, or only those for one msgId. Sorted by msgId, then path.
export function listProposals(doc, msgId) {
  const out = [];
  for (const p of proposalsOf(doc).values()) if (msgId == null || p.msgId === msgId) out.push(p);
  return out.sort((a, b) => (a.msgId < b.msgId ? -1 : a.msgId > b.msgId ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// fn(listProposals(doc)) runs after every change to the proposals, local or remote. Returns the unobserve function.
export function observeProposals(doc, fn) {
  const m = proposalsOf(doc);
  const handler = () => fn(listProposals(doc));
  m.observe(handler);
  return () => m.unobserve(handler);
}
