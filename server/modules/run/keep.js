// Keeps the files a run step left in its work folder: text goes into the project (and to the linked folder), binary files go
// to the linked folder. Decisions only; the disk rules are in output.js and folder/files.js. Returns the lines to print.
import { createHash } from 'node:crypto';
import { requireRole } from '../../lib/access.js';
import { isUntitled } from '../folder/files.js';
import { changedSince, KEEP, readRegular } from './output.js';

const shaText = (text) => createHash('sha256').update(text).digest('hex');
const canonText = (text) => text.replace(/\r\n/g, '\n');

// The first "name (from run).ext", "name (from run 2).ext", ... that is free in the project and on the linked disk.
async function copyNameFor(rel, taken, folder, projectId, root) {
  const slash = rel.lastIndexOf('/');
  const dir = rel.slice(0, slash + 1);
  const name = rel.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i <= 100; i++) {
    const candidate = `${dir}${stem} (from run${i > 1 ? ` ${i}` : ''})${ext}`;
    if (taken.has(candidate)) continue;
    if (root && (await folder.diskState(projectId, candidate)).kind !== 'missing') continue;
    return candidate;
  }
  throw new Error('Could not find a free name for the program\'s version.');
}

export async function keepRunFiles({ ctx, workdir, before, projectId, userId, startFiles, startBinaries, stagedName }) {
  const lines = [];
  const kept = []; // names as they now are in the project or folder
  const copies = []; // { from, target }
  const finish = () => {
    if (kept.length) lines.unshift(`Kept: ${[...kept].sort().join(', ')}`);
    for (const c of copies) lines.push(`Saved as ${c.target}: ${c.from} changed while the program ran, so the program's version was kept beside it.`);
    return lines.map((l) => `${l}\n`);
  };

  const { items, rejected, more } = await changedSince(workdir, before);
  for (const r of rejected) lines.push(`Not kept: ${r.rel}: ${r.reason}.`);
  if (more) lines.push('Not kept: the rest of the work folder was not checked: too many entries.');
  if (!items.length) return finish();

  // The person must still be an Editor when the files are written, not only when the run started.
  try {
    requireRole(ctx.db, projectId, userId, 'Editor');
  } catch {
    for (const i of items) lines.push(`Not kept: ${i.rel}: you no longer have the Editor role on this project.`);
    return finish();
  }

  const folder = ctx.services.folder;
  const root = folder.linkRoot(projectId);
  const now = await ctx.services.sync.getProjectFiles(projectId);
  if (items.length > KEEP.count) lines.push(`Not kept: ${items.length - KEEP.count} more files: over the limit of ${KEEP.count} files.`);

  // Read and check every file first. Only then is anything written.
  const pending = [];
  let total = 0;
  for (const { rel } of items.slice(0, KEEP.count)) {
    if (isUntitled(rel)) { lines.push(`Not kept: ${rel}: an unnamed file is never saved from a run.`); continue; }
    if (rel === stagedName) { lines.push(`Not kept: ${rel}: it is the copy made to run an unnamed file.`); continue; }
    const r = await readRegular(workdir, rel, KEEP.binary);
    if (r.reason) { lines.push(`Not kept: ${rel}: ${r.reason}.`); continue; }
    if (r.tooBig) { lines.push(`Not kept: ${rel}: over 50 MB.`); continue; }
    let text = textOrNull(r.buf);
    if (text !== null && r.buf.length > KEEP.text && root) text = null; // too big for the project: straight to the folder, like a binary file
    if (text !== null && r.buf.length > KEEP.text) { lines.push(`Not kept: ${rel}: over 1 MB.`); continue; }
    if (total + r.buf.length > KEEP.total) { lines.push(`Not kept: ${rel}: the files of this run are over 100 MB in all.`); continue; }
    total += r.buf.length;
    pending.push({ rel, buf: r.buf, text });
  }

  const taken = new Set(now.keys());
  const texts = []; // { from, target, text, prior }
  for (const p of pending) {
    if (p.text !== null) {
      const curText = now.get(p.rel);
      if (curText !== undefined && canonText(curText) === canonText(p.text)) continue; // the project has this text already
      const startText = startFiles.get(p.rel);
      const disk = root ? await folder.diskState(projectId, p.rel) : null;
      const exists = curText !== undefined || (disk !== null && disk.kind !== 'missing');
      let target = p.rel;
      if (exists) {
        // Replaced only when the project and, in a linked project, the disk still hold what the run started with.
        const startSha = startText === undefined ? null : shaText(canonText(startText));
        const projectSame = startSha !== null && curText !== undefined && shaText(canonText(curText)) === startSha;
        const diskSame = !root || (disk.kind === 'missing' ? startSha === null : disk.kind === 'text' && disk.sha === startSha);
        if (!(projectSame && diskSame)) target = await copyNameFor(p.rel, taken, folder, projectId, root);
      }
      taken.add(target);
      texts.push({ from: p.rel, target, text: canonText(p.text), prior: curText, copied: target !== p.rel });
      continue;
    }
    // Binary: only into a linked folder.
    if (!root) { lines.push(`Not kept: ${p.rel}: this project has no folder linked, so binary files cannot be kept.`); continue; }
    const startSha = startBinaries.get(p.rel) ?? null;
    if (startSha !== null && createHash('sha256').update(p.buf).digest('hex') === startSha) continue; // the copy the run read, unchanged
    try {
      const r = await folder.keepBinary(projectId, p.rel, p.buf, startSha);
      kept.push(r.path);
      if (r.copied) copies.push({ from: p.rel, target: r.path });
    } catch (e) {
      lines.push(`Not kept: ${p.rel}: ${e.message}`);
    }
  }

  // Text goes into the project. In a linked project the folder is written now; a text the folder could not write is undone.
  for (const w of texts) await ctx.services.sync.writeFile(projectId, w.target, w.text);
  const errors = root && texts.length ? (await folder.saveNow(projectId)).errors : [];
  for (const w of texts) {
    const failure = errors.find((e) => e.path === w.target) ?? errors.find((e) => e.path === '');
    if (failure) {
      if (w.prior === undefined) await ctx.services.sync.deleteFile(projectId, w.target);
      else await ctx.services.sync.writeFile(projectId, w.target, w.prior);
      lines.push(`Not kept: ${w.from}: ${failure.message}`);
      continue;
    }
    kept.push(w.target);
    if (w.copied) copies.push({ from: w.from, target: w.target });
  }
  return finish();
}

function textOrNull(buf) {
  if (buf.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return null; }
}
