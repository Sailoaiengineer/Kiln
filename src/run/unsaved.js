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

// The language the server runs a file as, by its name's extension (the list from /api/run/languages), or null.
export function runnableLanguage(path, serverList) {
  const ext = /\.([^./]+)$/.exec(path ?? '')?.[1]?.toLowerCase();
  return ext ? serverList?.find((l) => (l.extensions ?? []).some((e) => e.slice(1).toLowerCase() === ext)) ?? null : null;
}

// What the list says when the open file cannot run. A web page is shown in Preview, not run.
export function notRunnableText(path) {
  const name = path.split('/').pop();
  return /\.html?$/i.test(name) ? `${name} is a web page. Use Preview to see it, or pick a file to run.` : `${name} can’t run. Pick a file to run.`;
}
