// Runs the web extension host (worker-host.js) with a fake worker `self`, as the sandbox would, and plays the host side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('./worker-host.js', import.meta.url), 'utf8');

function start(calls = {}) {
  const out = [], listeners = [];
  const self = { postMessage: (m) => out.push(JSON.parse(JSON.stringify(m))), addEventListener: (_, f) => listeners.push(f) };
  new Function('self', SRC)(self);
  const send = (m) => Promise.all(listeners.map((f) => f({ data: m })));
  // Answer the worker's calls to the host, like host.js does.
  const pump = setInterval(() => {
    for (const m of out.splice(0)) {
      if (m.t === 'call') {
        Promise.resolve().then(() => (calls[m.method] ? calls[m.method](...m.args) : undefined))
          .then((result) => send({ t: 'reply', reqId: m.reqId, result }), (e) => send({ t: 'reply', reqId: m.reqId, error: e.message }));
      } else seen.push(m);
    }
  }, 1);
  const seen = [];
  let req = 1000;
  const ask = (m) => new Promise((resolve, reject) => {
    const reqId = req++;
    const iv = setInterval(() => { const i = seen.findIndex((x) => x.t === 'reply' && x.reqId === reqId); if (i >= 0) { clearInterval(iv); const r = seen.splice(i, 1)[0]; if (r.error) reject(new Error(r.error)); else resolve(r.result); } }, 1);
    send({ ...m, reqId });
  });
  const until = async (pred) => { for (let i = 0; i < 500; i++) { const m = seen.find(pred); if (m) return m; await new Promise((r) => setTimeout(r, 2)); } throw new Error('timeout'); };
  return { send, ask, seen, until, stop: () => clearInterval(pump) };
}

// Written against the VS Code API the same way Microsoft's samples are (helloworld, completions, status bar, reverse word, diagnostics).
const EXT = `
const vscode = require('vscode');
exports.activate = function (context) {
  context.subscriptions.push(vscode.commands.registerCommand('demo.hello', () => vscode.window.showInformationMessage('Hello from ' + vscode.workspace.getConfiguration('demo').get('name'))));
  context.subscriptions.push(vscode.commands.registerCommand('demo.reverse', () => {
    const ed = vscode.window.activeTextEditor; if (!ed) return 'no editor';
    const word = ed.document.getText(ed.selection);
    return ed.edit((b) => b.replace(ed.selection, word.split('').reverse().join('')));
  }));
  vscode.languages.registerCompletionItemProvider('plaintext', {
    provideCompletionItems(doc, pos) {
      const a = new vscode.CompletionItem('Hello World!');
      const b = new vscode.CompletionItem('Good part of the day', vscode.CompletionItemKind.Snippet);
      b.insertText = new vscode.SnippetString('Good \${1|morning,afternoon,evening|}.');
      b.documentation = new vscode.MarkdownString('Inserts a snippet');
      const line = doc.lineAt(pos).text.slice(0, pos.character);
      return line.endsWith('console.') ? [new vscode.CompletionItem('log', vscode.CompletionItemKind.Method)] : [a, b];
    },
  }, '.');
  vscode.languages.registerHoverProvider({ language: 'plaintext' }, { provideHover(doc, pos) { const r = doc.getWordRangeAtPosition(pos); return r && new vscode.Hover('Word: **' + doc.getText(r) + '**', r); } });
  vscode.languages.registerDocumentFormattingEditProvider('plaintext', { provideDocumentFormattingEdits(doc) { return [vscode.TextEdit.replace(doc.lineAt(0).range, doc.lineAt(0).text.toUpperCase())]; } });
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.command = 'demo.hello';
  const update = () => { const ed = vscode.window.activeTextEditor; const n = ed ? ed.selections.reduce((p, s) => p + (s.end.line - s.start.line), 0) : 0; if (n > 0) { item.text = '$(megaphone) ' + n + ' line(s) selected'; item.show(); } else item.hide(); };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(update), vscode.window.onDidChangeTextEditorSelection(update));
  const diags = vscode.languages.createDiagnosticCollection('test');
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((d) => { if (d.fileName.endsWith('bad.txt')) diags.set(d.uri, [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 3), 'bad word', vscode.DiagnosticSeverity.Warning)]); }));
  context.globalState.update('runs', (context.globalState.get('runs', 0)) + 1);
  return { ok: true };
};`;

test('loads a web extension, registers its parts and answers the host', async () => {
  const shown = [], edits = [], saved = [];
  const w = start({
    showMessage: (level, msg) => { shown.push([level, msg]); return -1; },
    applyEdits: (path, e) => { edits.push([path, e]); return true; },
    saveState: (...a) => { saved.push(a); return true; },
  });
  try {
    await w.send({ t: 'open', path: 'notes.txt', languageId: 'plaintext', text: 'hello world\nsecond line\nthird', version: 1 });
    await w.send({ t: 'load', settings: { 'demo.name': 'Kiln' }, exts: [{ id: 'acme.demo', code: EXT, pkg: {}, settings: { 'demo.name': 'World' } }] });
    await w.until((m) => m.t === 'ready');
    assert.ok(w.seen.some((m) => m.t === 'command' && m.id === 'demo.hello'));
    assert.deepEqual(w.seen.filter((m) => m.t === 'provider').map((m) => [m.kind, m.languages]), [['completion', ['plaintext']], ['hover', ['plaintext']], ['format', ['plaintext']]]);
    assert.deepEqual(saved[0], ['acme.demo', 'global', { runs: 1 }]);

    await w.ask({ t: 'run', id: 'demo.hello', ext: 'acme.demo' });
    assert.deepEqual(shown, [['info', 'Hello from Kiln']], 'a saved setting wins over the default');

    const completion = w.seen.find((m) => m.kind === 'completion');
    const res = await w.ask({ t: 'provide', handle: completion.handle, args: { path: 'notes.txt', position: { line: 0, character: 5 } } });
    assert.deepEqual(res.items.map((i) => [i.label, i.kind]), [['Hello World!', 'Text'], ['Good part of the day', 'Snippet']]);
    assert.equal(res.items[1].insert.snippet, 'Good ${1|morning,afternoon,evening|}.');
    assert.equal(res.items[1].documentation, 'Inserts a snippet');

    const hover = w.seen.find((m) => m.kind === 'hover');
    const h = await w.ask({ t: 'provide', handle: hover.handle, args: { path: 'notes.txt', position: { line: 1, character: 2 } } });
    assert.deepEqual(h, { contents: ['Word: **second**'], range: { start: { line: 1, character: 0 }, end: { line: 1, character: 6 } } });

    const fmt = w.seen.find((m) => m.kind === 'format');
    const fe = await w.ask({ t: 'provide', handle: fmt.handle, args: { path: 'notes.txt', options: { tabSize: 2, insertSpaces: true } } });
    assert.deepEqual(fe, [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 11 } }, newText: 'HELLO WORLD' }]);

    // Select "world" on line 0 and lines 0-2: the reverse command edits, the status bar counts lines.
    await w.send({ t: 'active', path: 'notes.txt', selections: [{ anchor: { line: 0, character: 6 }, active: { line: 0, character: 11 } }] });
    await w.ask({ t: 'run', id: 'demo.reverse', ext: 'acme.demo' });
    assert.deepEqual(edits, [['notes.txt', [{ range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } }, newText: 'dlrow' }]]]);
    await w.send({ t: 'active', path: 'notes.txt', selections: [{ anchor: { line: 0, character: 0 }, active: { line: 2, character: 1 } }] });
    const st = await w.until((m) => m.t === 'status' && m.item.visible);
    assert.equal(st.item.text, '$(megaphone) 2 line(s) selected');
    assert.equal(st.item.command, 'demo.hello');

    await w.send({ t: 'open', path: 'bad.txt', languageId: 'plaintext', text: 'bad text', version: 1 });
    const d = await w.until((m) => m.t === 'diagnostics' && m.path === 'bad.txt');
    assert.deepEqual(d.items, [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, message: 'bad word', severity: 1, source: '', code: '' }]);
  } finally { w.stop(); }
});

test('an extension that fails to load or start is reported, and the others still run', async () => {
  const w = start();
  try {
    await w.send({ t: 'load', settings: {}, exts: [
      { id: 'acme.broken', code: 'throw new Error("boom")', pkg: {} },
      { id: 'acme.node', code: 'require("fs"); exports.activate = () => {}', pkg: {} },
      { id: 'acme.esm', code: 'export function activate() {}', pkg: {} },
      { id: 'acme.bad-start', code: 'exports.activate = () => { throw new Error("nope") }', pkg: {} },
      { id: 'acme.ok', code: 'const v = require("vscode"); exports.activate = () => { v.commands.registerCommand("ok.run", () => 42); }', pkg: {} },
    ] });
    await w.until((m) => m.t === 'ready');
    const errs = Object.fromEntries(w.seen.filter((m) => m.t === 'log' && m.level === 'error').map((m) => [m.ext, m.msg]));
    assert.match(errs['acme.broken'], /boom/);
    assert.match(errs['acme.node'], /needs "fs"/);
    assert.match(errs['acme.esm'], /ES module/);
    assert.match(errs['acme.bad-start'], /nope/);
    assert.equal(await w.ask({ t: 'run', id: 'ok.run', ext: 'acme.ok' }), 42);
  } finally { w.stop(); }
});

test('the VS Code text model: positions, lines, words and edits', async () => {
  const w = start();
  try {
    const code = `const v = require('vscode'); exports.activate = () => { v.commands.registerCommand('t.doc', () => {
      const d = v.window.activeTextEditor.document;
      const r = new v.Range(1, 2, 0, 1);
      return { lines: d.lineCount, off: d.offsetAt(new v.Position(1, 3)), pos: d.positionAt(9), word: d.getText(d.getWordRangeAtPosition(new v.Position(1, 4))),
        range: [r.start.line, r.start.character, r.end.line], line: d.lineAt(1).firstNonWhitespaceCharacterIndex, uri: d.uri.toString(), name: d.fileName,
        clamp: d.validatePosition(new v.Position(9, 99)), glob: true };
    }); };`;
    await w.send({ t: 'open', path: 'src/a b.js', languageId: 'javascript', text: 'abc\n  def ghi\n', version: 3 });
    await w.send({ t: 'load', settings: {}, exts: [{ id: 'acme.t', code, pkg: {} }] });
    await w.until((m) => m.t === 'ready');
    await w.send({ t: 'active', path: 'src/a b.js', selections: [] });
    const r = await w.ask({ t: 'run', id: 't.doc' });
    assert.deepEqual(r, { lines: 3, off: 7, pos: { line: 1, character: 5 }, word: 'def', range: [0, 1, 1], line: 2, uri: 'file:///src/a%20b.js', name: '/src/a b.js', clamp: { line: 2, character: 0 }, glob: true });
  } finally { w.stop(); }
});
