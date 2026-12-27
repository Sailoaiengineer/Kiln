// Disk side of the files a run leaves behind: what the run step changed in its work folder, read without following links.
// The work folder is untrusted output. Nothing here opens a link, a non-regular file or a second hard link, and every
// name must pass legal(). The project decisions are in keep.js.
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { legal } from '../../lib/project-files.js';

import { MAX_BINARY, MAX_FILE, RUN_FILE_LIMIT, RUN_TOTAL_LIMIT } from '../folder/files.js';

export const KEEP = { count: RUN_FILE_LIMIT, text: MAX_FILE, binary: MAX_BINARY, total: RUN_TOTAL_LIMIT, walk: 5000 };
const CACHE_DIRS = new Set(['__pycache__', 'node_modules', '.git']);
const MAX_PATH = 256;

// Caches, git and hidden top folders are never output of the program: left out, without a line.
export function leftOut(rel) {
  return rel.startsWith('.') || rel.endsWith('.pyc') || rel.endsWith('.kiln-tmp') || rel.split('/').some((s) => CACHE_DIRS.has(s));
}
export const legalName = (rel) => rel.length <= MAX_PATH && legal(rel);

const sigOf = (st) => `${st.size}:${st.mtimeNs}:${st.ino}:${st.ctimeNs}`;

// Every entry under root (bigint stats, links not followed, no cache names). more: the walk stopped at KEEP.walk.
async function listTree(root) {
  const out = [];
  let more = false;
  const walk = async (rel) => {
    for (const ent of await readdir(rel ? join(root, rel) : root, { withFileTypes: true })) {
      const p = rel ? `${rel}/${ent.name}` : ent.name;
      if (leftOut(p)) continue;
      if (out.length >= KEEP.walk) { more = true; return; }
      const st = await lstat(join(root, p), { bigint: true }).catch(() => null);
      if (!st) continue;
      out.push({ rel: p, st });
      if (st.isDirectory()) await walk(p);
      if (more) return;
    }
  };
  await walk('');
  return { entries: out, more };
}

// Signatures of the regular files under root, taken right before the run step.
export async function snapshot(root) {
  const { entries } = await listTree(root);
  const sigs = new Map();
  for (const { rel, st } of entries) if (st.isFile()) sigs.set(rel, sigOf(st));
  return sigs;
}

// What the run step made or changed: { items: [{ rel, st }], rejected: [{ rel, reason }] }. items are regular files only.
export async function changedSince(root, before) {
  const { entries, more } = await listTree(root);
  const items = [];
  const rejected = [];
  for (const { rel, st } of entries) {
    if (st.isDirectory()) continue;
    const isNew = !before.has(rel);
    if (st.isSymbolicLink()) { if (isNew) rejected.push({ rel, reason: 'it is a link' }); continue; }
    if (!st.isFile()) { if (isNew) rejected.push({ rel, reason: 'it is not a regular file' }); continue; }
    if (!isNew && before.get(rel) === sigOf(st)) continue; // compile results and caches are not changed by the run step
    if (!legalName(rel)) { rejected.push({ rel, reason: 'illegal name' }); continue; }
    if (st.nlink > 1n) { rejected.push({ rel, reason: 'it is a link' }); continue; }
    items.push({ rel, st });
  }
  items.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { items, rejected, more };
}

// Reads a regular file in the work folder, never through a link. { buf } | { tooBig: true } | { reason }.
// shortcut: the process driver (dev and tests only) has no isolation, so a program that keeps writing after its step ends
// (a process that left the group) can race this read; the docker driver reads only after its container is gone.
// The read is capped at the size the file had when opened, plus one byte, so a file that grows during the read is refused.
export async function readRegular(root, rel, limit) {
  const abs = join(root, ...rel.split('/'));
  const real = await realpath(abs).catch(() => null);
  if (!real || !real.startsWith(join(await realpath(root), sep))) return { reason: 'it is a link' };
  const fh = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!fh) return { reason: 'it is a link or cannot be read' };
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { reason: 'it is not a regular file' };
    if (st.nlink > 1) return { reason: 'it is a link' };
    if (st.size > limit) return { tooBig: true };
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
      if (n > st.size) return { reason: 'it was still being written' };
    }
    return { buf: buf.subarray(0, n) };
  } finally {
    await fh.close();
  }
}
