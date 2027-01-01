// Untitled tabs: which language a run uses, and the name to suggest when the file is saved. Pure, see unsaved.test.js.
import { languageForPath, LANGUAGES } from '../languages/registry.js';

const UNTITLED = /(^|\/)Untitled-\d+$/;
export const isUntitled = (path) => UNTITLED.test(path ?? '');
// The "Select a language" hint shows in an empty Untitled file until a language is picked, as VS Code's own does.
export const wantsUntitledHint = (path, languageId, length) => isUntitled(path) && length === 0 && (!languageId || languageId === 'plaintext');

// What Run does with an Untitled tab. remembered: the language picked for this tab. guess: guessLanguage(text).
// -> { action: 'run', language } | { action: 'save' } (a website needs a file name) | { action: 'ask' } (show the list).
// serverList (optional): a remembered language the server does not run gives { action: 'cant' }.
export function unsavedRunPlan(remembered, guess, serverList) {
  if (remembered === 'html') return { action: 'save' };
  if (remembered && serverList && !serverList.some((l) => l.id === remembered)) return { action: 'cant' };
  if (remembered) return { action: 'run', language: remembered };
  if (guess?.sure && guess.id === 'html') return { action: 'save' };
  if (guess?.sure && guess.id) return { action: 'run', language: guess.id };
  return { action: 'ask' };
}

// The page Run opens for a website file: the .html file itself, or the first page whose text names this .css or .js file.
// htmlFiles: [{ path, text }] for the project's pages. Null for any other file, so it runs as code.
export function websitePage(path, htmlFiles) {
  if (/\.html?$/i.test(path)) return path;
  if (!/\.(css|js)$/i.test(path)) return null;
  const name = path.slice(path.lastIndexOf('/') + 1);
  // shortcut: compares file names, not folders; resolve the links when two folders hold files of the same name.
  const links = (text) => [...text.matchAll(/\b(?:src|href)\s*=\s*["']?([^"'\s>?#]+)/gi)].map((m) => m[1].slice(m[1].lastIndexOf('/') + 1));
  return htmlFiles.find((f) => links(f.text).includes(name))?.path ?? null;
}

// Program output that says a page-only name is missing: the code belongs in a website.
export const namesPage = (text) => /\b(document|window) is not defined/.test(text);

// The language an Untitled tab shows and colours as: the one picked for it, else a sure guess, else null.
export const effectiveLanguage = (remembered, guess) => remembered || (guess?.sure ? guess.id : null) || null;

// Extension a file in this language is saved with: .html for a website, else the server's first extension.
export function extensionFor(id, serverList) {
  if (!id) return '';
  if (id === 'html') return '.html';
  return serverList?.find((l) => l.id === id)?.extensions?.[0] ?? LANGUAGES.find((l) => l.id === id)?.extensions?.[0] ?? '';
}

// The editor language (Monaco/VS Code id) an Untitled file is coloured as, for a run language or any other language picked.
export function modelLanguageFor(id, serverList) {
  if (!id) return 'plaintext';
  if (id !== 'html' && serverList?.some((l) => l.id === id)) return monacoIdFor(extensionFor(id, serverList));
  // Else one of Kiln's, or one VS Code named (an installed extension's language), kept as it is.
  return LANGUAGES.some((l) => l.id === id) || serverList ? id : monacoIdFor(extensionFor(id, serverList));
}

// The other way: the Kiln language for an editor language picked in VS Code's own list (null for plain text).
export function languageForModel(modelId, serverList) {
  if (!modelId || modelId === 'plaintext') return null;
  if (modelId === 'html') return 'html';
  return serverList?.find((l) => l.extensions?.[0] && monacoIdFor(l.extensions[0]) === modelId)?.id ?? modelId;
}

// New Text File's list: every language, not only the ones Run knows. The server's languages keep their ids (Run uses
// them), HTML is a website, and every other language Kiln colours is added, unless a server language has its file type.
// -> [{ id, name, available?, runs }] by name.
export function languageChoices(serverList, known = LANGUAGES) {
  const server = serverList ?? [];
  const runExts = new Set(server.flatMap((l) => l.extensions ?? []).map((e) => e.toLowerCase()));
  const others = known.filter((l) => l.id !== 'html' && !server.some((s) => s.id === l.id) && !(l.extensions[0] && runExts.has(l.extensions[0].toLowerCase())));
  return [
    { id: 'html', name: 'HTML (website)', runs: true },
    ...server.map((l) => ({ ...l, runs: true })),
    ...others.map((l) => ({ id: l.id, name: l.name, runs: false })),
  ].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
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

// The "Which language is this?" list: the likely one first, then the installed ones, then the rest.
export function pickOrder(list, likely) {
  const rank = (l) => (l.available === false ? 2 : l.id === likely ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b));
}
