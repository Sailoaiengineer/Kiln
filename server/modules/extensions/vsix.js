// Reads a VS Code extension package (.vsix) and keeps only what Kiln can use:
// colour themes, snippets, languages (with their settings), TextMate grammars, and a web extension's browser code.
// Node.js code (`main` without `browser`) can't run in Kiln; it is reported, not kept.
import { posix } from 'node:path';
import { readZip } from './zip.js';
import { parseJsonc } from '../../lib/jsonc.js';

const MAX_KEPT_BYTES = 30 * 1024 * 1024;
const NAME_RX = /^[a-z0-9][a-z0-9-]{0,62}$/i;

export class VsixError extends Error {}

// Path inside the package (under extension/) for a path written in package.json, or null if it leaves the package.
function inPkg(rel, from = '') {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const p = posix.normalize(posix.join(from, rel.replace(/\\/g, '/')));
  return p.startsWith('..') || p.startsWith('/') ? null : p;
}

// "%key%" strings in package.json come from package.nls.json.
function localize(v, nls) {
  if (typeof v === 'string') {
    const m = /^%([^%]+)%$/.exec(v);
    if (!m || !(m[1] in nls)) return v;
    const t = nls[m[1]];
    return typeof t === 'string' ? t : typeof t?.message === 'string' ? t.message : v;
  }
  if (Array.isArray(v)) return v.map((x) => localize(x, nls));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, localize(x, nls)]));
  return v;
}

const arr = (v) => (Array.isArray(v) ? v : []);
const strs = (v) => arr(v).filter((x) => typeof x === 'string');

export function readVsix(buf) {
  let zip;
  try { zip = readZip(buf); } catch (e) { throw new VsixError(`This file is not a VS Code extension (.vsix): ${e.message}`); }
  const read = (p) => { const f = zip.get('extension/' + p); return f ? f() : null; };
  const pkgBuf = read('package.json');
  if (!pkgBuf) throw new VsixError('This file is not a VS Code extension: it has no extension/package.json');
  let pkg;
  try { pkg = parseJsonc(pkgBuf.toString('utf8')); } catch { throw new VsixError('The extension package.json is not valid JSON'); }
  let nls = {};
  const nlsBuf = read('package.nls.json');
  if (nlsBuf) { try { nls = parseJsonc(nlsBuf.toString('utf8')) ?? {}; } catch { /* keep the raw %keys% */ } }
  pkg = localize(pkg, nls);

  const publisher = String(pkg.publisher ?? '').trim(), name = String(pkg.name ?? '').trim();
  if (!NAME_RX.test(publisher) || !NAME_RX.test(name)) throw new VsixError('The extension needs a valid publisher and name in package.json');
  const version = String(pkg.version ?? '0.0.0').trim().slice(0, 40) || '0.0.0';
  const id = `${publisher}.${name}`.toLowerCase();

  const files = new Map(); // path under extension/ -> Buffer
  let kept = 0;
  const keep = (p) => {
    if (!p) return false;
    if (files.has(p)) return true;
    const b = read(p);
    if (!b) return false;
    kept += b.length;
    if (kept > MAX_KEPT_BYTES) throw new VsixError('The extension is too large for Kiln (over 30 MB of usable files)');
    files.set(p, b);
    return true;
  };
  const c = pkg.contributes && typeof pkg.contributes === 'object' ? pkg.contributes : {};
  const missing = [];

  const themes = [];
  for (const t of arr(c.themes)) {
    const path = inPkg(t?.path);
    if (!keepTheme(path, keep, read)) { missing.push(t?.path); continue; }
    themes.push({ id: String(t.id ?? t.label ?? path), label: String(t.label ?? t.id ?? path), uiTheme: String(t.uiTheme ?? 'vs-dark'), path });
  }
  const snippets = [];
  for (const s of arr(c.snippets)) {
    const path = inPkg(s?.path);
    if (!keep(path)) { missing.push(s?.path); continue; }
    snippets.push({ language: typeof s.language === 'string' ? s.language : null, path });
  }
  const languages = [];
  for (const l of arr(c.languages)) {
    if (typeof l?.id !== 'string' || !l.id) continue;
    const configuration = inPkg(l.configuration);
    if (configuration && !keep(configuration)) missing.push(l.configuration);
    languages.push({
      id: l.id, aliases: strs(l.aliases), extensions: strs(l.extensions), filenames: strs(l.filenames),
      configuration: configuration && files.has(configuration) ? configuration : null,
    });
  }
  const grammars = [];
  for (const g of arr(c.grammars)) {
    const path = inPkg(g?.path);
    if (typeof g?.scopeName !== 'string' || !keep(path)) { missing.push(g?.path); continue; }
    grammars.push({
      language: typeof g.language === 'string' ? g.language : null, scopeName: g.scopeName, path,
      embeddedLanguages: g.embeddedLanguages && typeof g.embeddedLanguages === 'object' ? g.embeddedLanguages : {},
      injectTo: strs(g.injectTo),
    });
  }
  const commands = arr(c.commands).filter((x) => typeof x?.command === 'string')
    .map((x) => ({ command: x.command, title: String(x.title ?? x.command), category: typeof x.category === 'string' ? x.category : '' }));
  const keybindings = arr(c.keybindings).filter((k) => typeof k?.command === 'string' && typeof k?.key === 'string')
    .map((k) => ({ command: k.command, key: k.key, mac: typeof k.mac === 'string' ? k.mac : null }));
  const settings = {};
  for (const conf of Array.isArray(c.configuration) ? c.configuration : [c.configuration]) {
    for (const [k, v] of Object.entries(conf?.properties ?? {})) if (v && 'default' in v) settings[k] = v.default;
  }

  let browser = null;
  if (typeof pkg.browser === 'string') {
    const p = inPkg(pkg.browser);
    browser = [p, p && p + '.js'].find((x) => x && keep(x)) ?? null;
    if (!browser) missing.push(pkg.browser);
  }
  if (typeof pkg.icon === 'string') keep(inPkg(pkg.icon));
  const needsNode = typeof pkg.main === 'string' && !browser;
  const extensionPack = strs(pkg.extensionPack).map((x) => x.toLowerCase()).filter((x) => /^[a-z0-9-]+\.[a-z0-9-]+$/.test(x));

  const summary = {
    themes, snippets, languages, grammars, commands, keybindings, settings, browser, needsNode, extensionPack,
    icon: typeof pkg.icon === 'string' && files.has(inPkg(pkg.icon)) ? inPkg(pkg.icon) : null,
  };
  const usable = themes.length || snippets.length || languages.length || grammars.length || browser || extensionPack.length;
  if (!usable) {
    throw new VsixError(needsNode
      ? `${pkg.displayName || name} runs Node.js code, which Kiln can't run. Only themes, snippets, languages and web extensions work in Kiln.`
      : `${pkg.displayName || name} adds nothing that Kiln can use (themes, snippets, languages or web extension code).`);
  }
  return {
    id, publisher, name, version,
    displayName: String(pkg.displayName ?? name).slice(0, 120),
    description: String(pkg.description ?? '').slice(0, 400),
    summary, files, missing: missing.filter(Boolean),
  };
}

// A theme file may `include` a parent theme, and may keep its token colours in a separate file. Keep the whole chain.
function keepTheme(path, keep, read, depth = 0) {
  if (!keep(path)) return false;
  if (depth > 5) return true;
  let t;
  try { t = parseJsonc(read(path).toString('utf8')); } catch { return true; } // a plist theme: kept, the client skips it
  const dir = posix.dirname(path);
  if (typeof t?.tokenColors === 'string') keep(inPkg(t.tokenColors, dir));
  if (typeof t?.include === 'string') keepTheme(inPkg(t.include, dir), keep, read, depth + 1);
  return true;
}

// What an extension adds, in words, for the Extensions view.
export function describe(summary) {
  const out = [];
  if (summary.themes.length) out.push(summary.themes.length === 1 ? 'Colour theme' : `${summary.themes.length} colour themes`);
  const langs = summary.languages.map((l) => l.aliases[0] || l.id);
  if (langs.length) out.push(`Language: ${langs.slice(0, 3).join(', ')}${langs.length > 3 ? '…' : ''}`);
  else if (summary.grammars.length) out.push('Syntax colours');
  if (summary.snippets.length) out.push('Snippets');
  if (summary.browser) out.push(summary.commands.length ? `${summary.commands.length} command${summary.commands.length > 1 ? 's' : ''}` : 'Runs in Kiln');
  if (summary.extensionPack.length) out.push(`Pack of ${summary.extensionPack.length}`);
  return out;
}
