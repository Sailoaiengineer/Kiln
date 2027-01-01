// Terminal sessions over term.* events. Docker sandbox: a real sh with a pty inside its own container (runner.shell); keys,
// resize and close go straight to it. Process sandbox (dev): the Kiln shell below, a JS command set over the project files.
// Never a host shell. Sharing: the owner sets mode off | view | type; project members attach as watchers (read-only, or
// typing in type mode for Editors and above, checked on every input). Only the owner resizes, shares or closes.
import { HttpError, str } from '../../lib/http.js';
import { requireRole, newId, rank, roleIn } from '../../lib/access.js';

const MAX_TERMS = 2;
const MAX_HISTORY = 50;
const SCROLLBACK = 64 * 1024; // characters replayed to a watcher on attach (64 KB of ASCII output)
const MODES = ['off', 'view', 'type'];
const UNNAMED = /(^|\/)Untitled-\d+$/; // a new file nobody has named yet (src/run/unsaved.js)
const PROMPT = 'kiln:/project$ ';
const CLEAR = '\x1b[2J\x1b[H';
const WELCOME = 'Kiln shell: a restricted shell over the project files (dev sandbox). Type help for commands.\r\n';
const HELP = [
  'Kiln shell commands:',
  '  help                  show this list',
  '  ls [dir]              list files in a folder',
  '  tree                  list every project file',
  '  cat <file>            print a file',
  '  languages             show which languages can run',
  '  run <file> [args...]  run a project file (Ctrl+C stops it)',
  '  checkpoint            start a review: Source Control shows every change from now on',
  '  clear                 clear the screen',
  '  exit                  close this terminal',
].join('\r\n') + '\r\n';

// runner (from index.js): start({ user, client, projectId, entry, args, listener }) -> Promise<{ runId, language, handle }>;
// shell({ user, projectId, cols, rows, listener }) -> Promise<handle>, listener.exit(result) when the shell ends; files(projectId) -> Promise<Map>.
// listener.output(runId, stream, data) / listener.exit(runId, result) for programs. handle: { write, kill }; a docker shell
// handle also has resize(cols, rows) and done (a promise that settles when the container is gone).
// languages() -> the list GET /api/run/languages serves.
export function initTerminal(ctx, runner) {
  const terms = new Map(); // termId -> term
  const docker = ctx.config.sandbox === 'docker';

  const prompt = docker ? '' : PROMPT; // docker: sh prints its own prompt, and our echo follows its lines
  const attached = (term) => [term.client, ...term.watchers.keys()];
  const ownerOf = (term) => ({ id: term.userId, name: term.user.name });
  const out = (term, data) => {
    if (term.exited) return;
    const text = data.replace(/\r?\n/g, '\r\n');
    term.scrollback += text;
    if (term.scrollback.length > 2 * SCROLLBACK) term.scrollback = term.scrollback.slice(-SCROLLBACK); // trimmed in batches, not per chunk
    for (const c of attached(term)) c.send({ t: 'term.output', termId: term.termId, data: text });
  };

  // Project members learn of a sharing change here; the terminal's attached clients get term.people (which carries the mode).
  const announce = (term) => ctx.hub.publish(`project:${term.projectId}`, { t: 'term.shared', projectId: term.projectId, termId: term.termId, mode: term.mode, owner: ownerOf(term) });
  // Owner first, then each watcher once, however many sockets they have open.
  const peopleOf = (term) => {
    const seen = new Map([[term.userId, { id: term.userId, name: term.user.name, owner: true }]]);
    for (const w of term.watchers.values()) if (!seen.has(w.id)) seen.set(w.id, { id: w.id, name: w.name, owner: false });
    return [...seen.values()];
  };
  const broadcast = (term, except) => {
    const msg = { t: 'term.people', termId: term.termId, mode: term.mode, people: peopleOf(term) };
    for (const c of attached(term)) if (c !== except) c.send(msg);
  };
  // Ends one watcher's attachment. A reason is pushed to that client; a socket that already closed gets nothing.
  const detach = (term, client, reason) => {
    if (!term.watchers.delete(client)) return;
    if (reason) client.send({ t: 'term.detached', termId: term.termId, reason });
    broadcast(term);
  };
  // Read from the db on every input: a role change takes effect on the next keystroke.
  const canType = (term, userId) => term.mode === 'type' && rank(roleIn(ctx.db, term.projectId, userId)) >= rank('Editor');

  const closeTerm = (term, code) => {
    if (term.exited) return;
    term.exited = true;
    terms.delete(term.termId);
    term.run?.handle.kill();
    term.shell?.kill();
    if (code !== undefined) term.client.send({ t: 'term.exit', termId: term.termId, code });
    for (const c of term.watchers.keys()) c.send({ t: 'term.exit', termId: term.termId, code: code ?? null });
    term.watchers.clear();
    if (term.mode !== 'off') { term.mode = 'off'; announce(term); }
  };

  const enqueue = (term, fn) => {
    term.chain = term.chain.then(fn).catch((e) => { if (!e.status) ctx.log('error', e); out(term, `\r\n${e.message ?? 'Terminal error'}\r\n`); });
  };

  const normalize = (p) => p.replace(/^\/project(?=\/|$)/, '').replace(/^\.?\/+/, '').replace(/\/+$/, '');

  // Shell commands. Each gets (term, args) and writes with out(); errors print as "<name>: <message>".
  const COMMANDS = {
    help: (term) => out(term, HELP),
    clear: (term) => out(term, CLEAR),
    async checkpoint(term) {
      if (!(await ctx.services.folder?.checkpoint(term.projectId))) throw new Error('this project is not a folder on this computer, so there is nothing to review');
      out(term, 'Checkpoint set. Source Control shows every change from now on, to accept or reject.\n');
    },
    exit: (term) => closeTerm(term, 0),
    async ls(term, [dir = '']) {
      const names = children([...(await runner.files(term.projectId)).keys()], normalize(dir));
      if (!names) throw new Error(`cannot access '${dir}': no such directory`);
      if (names.length) out(term, names.join('  ') + '\n');
    },
    async tree(term) {
      const paths = [...(await runner.files(term.projectId)).keys()].sort();
      const seen = new Set(); const lines = [];
      for (const p of paths) {
        const parts = p.split('/');
        parts.forEach((part, i) => {
          const key = parts.slice(0, i + 1).join('/');
          if (seen.has(key)) return;
          seen.add(key);
          lines.push('  '.repeat(i) + part + (i < parts.length - 1 ? '/' : ''));
        });
      }
      out(term, lines.length ? lines.join('\n') + '\n' : '(no files)\n');
    },
    async cat(term, [file]) {
      if (!file) throw new Error('missing file operand, usage: cat <file>');
      const content = (await runner.files(term.projectId)).get(normalize(file));
      if (content === undefined) throw new Error(`${file}: No such file`);
      out(term, content.endsWith('\n') ? content : content + '\n');
    },
    async languages(term) {
      for (const l of await runner.languages()) out(term, `${l.id.padEnd(12)} ${l.available ? 'available' : 'not available'}${l.version ? '  ' + l.version : ''}\n`);
    },
    async run(term, [file, ...args]) {
      if (!file) throw new Error('usage: run <file> [args...]');
      if (UNNAMED.test(normalize(file))) throw new Error(`${file} has no file name, so the terminal cannot tell its language: run it from the editor, or save it with a name.`);
      if (term.run) throw new Error('a program is already running; press Ctrl+C to stop it');
      term.run = await runner.start({ user: term.user, client: term.client, projectId: term.projectId, entry: normalize(file), args, listener: programListener(term) });
      if (term.exited) term.run.handle.kill(); // the terminal closed while the program was starting
    },
  };

  // A program started from the shell prints its output here; its exit prints the status and a fresh prompt.
  const programListener = (term) => ({
    output: (_runId, _stream, data) => out(term, data),
    exit: (_runId, r) => {
      term.run = null; term.pending = '';
      const status = r.error ?? (r.timedOut ? 'timed out' : r.killed ? 'stopped' : `exit ${r.code ?? r.signal ?? 'unknown'}`);
      out(term, `\n[${status} · ${r.durationMs ?? 0} ms]\n`);
      for (const d of r.diagnostics ?? []) out(term, `${d.file}:${d.line}:${d.column} ${d.severity}: ${d.message}\n`);
      out(term, prompt);
    },
  });

  async function execute(term, cmd) {
    const [name, ...args] = cmd.match(/"[^"]*"|'[^']*'|\S+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];
    if (!name) return;
    if (!Object.hasOwn(COMMANDS, name)) return out(term, `kiln: ${name}: command not found. Type help for commands, or run <file> to run a project file.\n`);
    try { await COMMANDS[name](term, args); } catch (e) { if (!e.status) ctx.log('error', e); out(term, `${name}: ${e.message}\n`); }
  }

  async function shellKey(term, ch) {
    if (ch === '\x03') { term.line = ''; return out(term, '^C\n' + prompt); }
    if (ch === '\r' || ch === '\n') {
      const cmd = term.line;
      term.line = ''; out(term, '\n');
      if (cmd.trim()) { term.history.push(cmd); if (term.history.length > MAX_HISTORY) term.history.shift(); }
      term.hist = term.history.length;
      await execute(term, cmd);
      if (!term.exited && !term.run) out(term, PROMPT);
      return;
    }
    if (ch === '\x7f' || ch === '\b') { if (term.line) { term.line = term.line.slice(0, -1); out(term, '\b \b'); } return; }
    if (ch === '\x0c') return out(term, CLEAR + prompt + term.line);
    if (ch >= ' ') { term.line += ch; out(term, ch); }
  }

  const recall = (term, step) => {
    const i = Math.min(Math.max(term.hist + step, 0), term.history.length);
    term.hist = i;
    term.line = term.history[i] ?? '';
    out(term, `\r\x1b[K${prompt}${term.line}`);
  };

  // Keys typed while a program runs go to its stdin, echoed locally; Enter sends the line.
  function programKey(term, ch) {
    const h = term.run.handle;
    if (ch === '\x03') { h.kill(); return out(term, '^C'); }
    if (ch === '\r' || ch === '\n') { out(term, '\n'); h.write(term.pending + '\n'); term.pending = ''; return; }
    if (ch === '\x7f' || ch === '\b') { if (term.pending) { term.pending = term.pending.slice(0, -1); out(term, '\b \b'); } return; }
    if (ch >= ' ') { term.pending += ch; out(term, ch); }
  }

  async function input(term, data) {
    if (docker) { term.shell?.write(data); return; } // the pty does the echo, line editing and history
    for (let i = 0; i < data.length && !term.exited; i++) {
      const ch = data[i];
      if (ch === '\n' && data[i - 1] === '\r') continue; // CRLF from a paste is one Enter
      if (ch === '\x1b') {
        const seq = /^\x1b\[[0-9;]*[A-Za-z~]/.exec(data.slice(i))?.[0] ?? '\x1b';
        i += seq.length - 1;
        if (!term.run && seq === '\x1b[A') recall(term, -1);
        else if (!term.run && seq === '\x1b[B') recall(term, 1);
        continue;
      }
      if (term.run) programKey(term, ch);
      else await shellKey(term, ch);
    }
  }

  async function open(client, msg) {
    const projectId = str(msg.projectId, 'projectId', { max: 100 });
    const user = client.user;
    requireRole(ctx.db, projectId, user.id, 'Editor');
    const cols = size(msg.cols), rows = size(msg.rows);
    if ([...terms.values()].filter((t) => t.userId === user.id).length >= MAX_TERMS) throw new HttpError(429, `At most ${MAX_TERMS} terminals per user`);
    const term = { termId: newId('t_'), userId: user.id, user, projectId, client, title: docker ? 'Shell' : 'Kiln shell', mode: 'off', watchers: new Map(), scrollback: '', line: '', history: [], hist: 0, pending: '', run: null, shell: null, exited: false, chain: Promise.resolve(), ended: null };
    terms.set(term.termId, term);
    if (docker) {
      const listener = { output: (data) => out(term, data), exit: (r) => closeTerm(term, r.code ?? 0) };
      // Keystrokes and resizes queue behind the shell start (not its end), so none reach a shell that does not exist yet.
      const ready = runner.shell({ user, projectId, cols, rows, listener }).then((h) => {
        if (term.exited) h.kill(); else term.shell = h;
        return h;
      }, (e) => {
        if (!e.status) ctx.log('error', e);
        out(term, `${e.message}\r\n`); closeTerm(term, 1);
      });
      term.chain = ready.then(() => {});
      term.ended = ready.then((h) => h?.done);
    } else {
      setImmediate(() => out(term, WELCOME + PROMPT));
    }
    return { termId: term.termId };
  }

  // Shared terminals a project member can see and attach to (mode off is private).
  function list(client, msg) {
    const projectId = str(msg.projectId, 'projectId', { max: 100 });
    requireRole(ctx.db, projectId, client.user.id, 'Viewer');
    return { terminals: [...terms.values()].filter((t) => t.projectId === projectId && t.mode !== 'off')
      .map((t) => ({ termId: t.termId, owner: ownerOf(t), mode: t.mode, title: t.title })) };
  }

  function attach(client, msg) {
    const term = terms.get(str(msg.termId, 'termId', { max: 100 }));
    if (!term) throw new HttpError(404, 'No such terminal');
    requireRole(ctx.db, term.projectId, client.user.id, 'Viewer'); // 404 for non-members
    if (term.userId === client.user.id) throw new HttpError(400, 'This is your own terminal');
    if (term.mode === 'off') throw new HttpError(404, 'No such terminal');
    term.watchers.set(client, { id: client.user.id, name: client.user.name });
    broadcast(term, client); // the reply below carries the same people list to the new watcher
    return { scrollback: term.scrollback.slice(-SCROLLBACK), mode: term.mode, owner: ownerOf(term), people: peopleOf(term) };
  }

  // Changing the mode to off detaches every watcher; the owner's own session is untouched.
  function share(term, mode) {
    if (term.mode === mode) return { termId: term.termId, mode };
    term.mode = mode;
    if (mode === 'off') for (const c of [...term.watchers.keys()]) detach(term, c, 'off');
    broadcast(term);
    announce(term);
    return { termId: term.termId, mode };
  }

  ctx.hub.on('term.', (client, msg) => {
    if (msg.t === 'term.open') return open(client, msg);
    if (msg.t === 'term.list') return list(client, msg);
    if (msg.t === 'term.attach') return attach(client, msg);
    const termId = str(msg.termId, 'termId', { max: 100 });
    const term = terms.get(termId);
    const owner = term?.userId === client.user.id;
    if (!term || (!owner && !term.watchers.has(client))) throw new HttpError(404, 'No such terminal');
    switch (msg.t) {
      case 'term.input': {
        const data = str(msg.data, 'data', { max: 65536 });
        if (!owner && !canType(term, client.user.id)) throw new HttpError(403, 'This terminal is not open for you to type in');
        enqueue(term, () => input(term, data));
        return {};
      }
      case 'term.resize': {
        if (!owner) throw new HttpError(403, 'Only the owner can resize this terminal');
        const cols = size(msg.cols), rows = size(msg.rows);
        if (docker) enqueue(term, () => term.shell?.resize(cols, rows));
        return {};
      }
      case 'term.share': {
        if (!owner) throw new HttpError(403, 'Only the owner can share this terminal');
        requireRole(ctx.db, term.projectId, client.user.id, 'Editor');
        const mode = str(msg.mode, 'mode', { max: 10 });
        if (!MODES.includes(mode)) throw new HttpError(400, 'mode must be off, view or type');
        return share(term, mode);
      }
      case 'term.detach': if (!owner) detach(term, client); return {};
      case 'term.close':
        if (!owner) throw new HttpError(403, 'Only the owner can close this terminal');
        closeTerm(term);
        return {};
      default: throw new HttpError(400, `Unknown terminal message ${msg.t}`);
    }
  });

  ctx.hub.onClose((client) => {
    for (const t of [...terms.values()]) if (t.client === client) closeTerm(t); else detach(t, client);
  });
  // A removed member, or one demoted below Editor (projects fires this for both): their own terminals close, since a shell
  // reads live project files, and any terminal they watch detaches.
  ctx.services.projects?.onMemberRemoved((projectId, userId) => {
    for (const t of [...terms.values()]) {
      if (t.projectId !== projectId) continue;
      if (t.userId === userId) closeTerm(t, 1);
      else for (const [c, w] of [...t.watchers]) if (w.id === userId) detach(t, c, 'access');
    }
  });

  return {
    closeAll: () => {
      const ended = [...terms.values()].map((t) => t.ended ?? Promise.resolve());
      for (const t of [...terms.values()]) closeTerm(t);
      return Promise.allSettled(ended);
    },
  };
}

// Terminal size from the client: an integer 1-1000 (the pty has no other use for it).
function size(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new HttpError(400, 'cols and rows must be integers 1-1000');
  return n;
}

// Immediate children of a folder in a flat path list, folders with a trailing slash. null when the folder does not exist.
function children(paths, dir) {
  const prefix = dir ? dir + '/' : '';
  const names = new Set();
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const [head, ...rest] = p.slice(prefix.length).split('/');
    names.add(rest.length ? head + '/' : head);
  }
  if (dir && !names.size) return null;
  return [...names].sort();
}
