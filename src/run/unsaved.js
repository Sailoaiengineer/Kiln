// Untitled tabs: which language a run uses, and the name to suggest when the file is saved. Pure, see unsaved.test.js.
import { languageForPath } from '../languages/registry.js';

const UNTITLED = /(^|\/)Untitled-\d+$/;
export const isUntitled = (path) => UNTITLED.test(path ?? '');

// What Run does with an Untitled tab. remembered: the language picked for this tab. guess: guessLanguage(text).
// -> { action: 'run', language } | { action: 'save' } (a website needs a file name) | { action: 'ask' } (show the list).
export function unsavedRunPlan(remembered, guess) {
  if (remembered) return { action: 'run', language: remembered };
  if (guess?.sure && guess.id === 'html') return { action: 'save' };
  if (guess?.sure && guess.id) return { action: 'run', language: guess.id };
  return { action: 'ask' };
}

// The language an Untitled tab shows and colours as: the one picked for it, else a sure guess, else null.
export const effectiveLanguage = (remembered, guess) => remembered || (guess?.sure ? guess.id : null) || null;

// Extension a file in this language is saved with: .html for a website, else the server's first extension.
export function extensionFor(id, serverList) {
  if (!id) return '';
  if (id === 'html') return '.html';
  return serverList?.find((l) => l.id === id)?.extensions?.[0] ?? '';
}

// Monaco language id for a file extension, the same mapping the editor uses for named files.
export const monacoIdFor = (ext) => languageForPath('x' + ext).id;

// The file name Save As gets. A name with no extension gets ext (the language's). Throws a plain message when it cannot be used.
export function nameToSave(typed, ext) {
  const name = String(typed ?? '').trim();
  const base = name.slice(name.lastIndexOf('/') + 1);
  if (!base) throw new Error('Type a file name');
  const full = ext && !base.includes('.') ? name + ext : name;
  if (/[\\\0]/.test(full) || full.length > 256 || full.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error('That name is not allowed. Do not use \\ or empty, "." or ".." parts.');
  }
  if (isUntitled(full)) throw new Error('Choose a name other than Untitled-N');
  return full;
}

// main.<ext> for code, index.html for a website, with a number when taken. taken(name) says if a name is used in the folder.
export function suggestedName(id, taken, serverList) {
  const ext = extensionFor(id, serverList);
  if (!ext) return '';
  const base = id === 'html' ? 'index' : 'main';
  for (let n = 1; ; n++) {
    const name = (n === 1 ? base : `${base}-${n}`) + ext;
    if (!taken(name)) return name;
  }
}
