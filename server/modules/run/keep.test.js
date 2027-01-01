// Files a run leaves behind are kept. Real runs (python3 and gcc here), the process driver, real sync and folder modules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, truncateSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

async function setup({ folder = null, files = {} } = {}) {
  const t = await boot({ folderLocal: true });
  const owner = makeUser(t.ctx.db, 'Owner');
  let projectId;
  let dir = null;
  if (folder) {
    dir = mkdtempSync(join(tmpdir(), 'kiln-keep-'));
    for (const [rel, body] of Object.entries(folder)) {
      const p = join(dir, rel);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, body);
    }
    ({ projectId } = await t.ctx.services.folder.open(owner.user, dir));
  } else {
    projectId = makeProject(t.ctx.db, owner.user.id);
  }
  for (const [path, text] of Object.entries(files)) await t.ctx.services.sync.writeFile(projectId, path, text);
  const close = async () => { await t.close(); if (dir) rmSync(dir, { recursive: true, force: true }); };
  return { t, owner, projectId, dir, close, at: (rel) => join(dir, rel), files: () => t.ctx.services.sync.getProjectFiles(projectId) };
}

async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

// Starts a run as `token`. Every message the client gets is recorded in `seen`; exit() waits for run.exit.
async function start(s, token, entry, extra = {}) {
  const c = wsClient(s.t.port, token);
  await c.opened;
  const seen = [];
  c.ws.on('message', (d) => seen.push(JSON.parse(d.toString())));
  const started = await c.request({ t: 'run.start', projectId: s.projectId, entry, ...extra });
  assert.equal(started.t, 'run.start.ok', JSON.stringify(started));
  const out = (stream) => seen.filter((m) => m.t === 'run.output' && m.runId === started.runId && (!stream || m.stream === stream)).map((m) => m.data).join('');
  return {
    runId: started.runId,
    kill: () => c.send({ t: 'run.kill', runId: started.runId }),
    ready: (word = 'ready') => until(() => out().includes(word)),
    system: () => out('system'),
    output: () => out(),
    exit: async () => {
      const e = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 60000);
      c.close();
      return e;
    },
  };
}

// Python source as lines. JS strings keep the backslashes python needs.
const py = (...lines) => lines.join('\n') + '\n';

test('a text file the program writes is kept in the project and shows the kept line', async () => {
  const s = await setup({ files: { 'main.py': py('open("out.csv", "w").write("a,b\\n1,2\\n")') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    const exit = await run.exit();
    assert.equal(exit.code, 0);
    assert.equal((await s.files()).get('out.csv'), 'a,b\n1,2\n');
    assert.match(run.system(), /^Kept: out\.csv\n/m);
  } finally { await s.close(); }
});

test('a text file the project already had is replaced when neither the project nor the disk changed', async () => {
  const s = await setup({ files: { 'main.py': py('open("data.txt", "w").write("new\\n")'), 'data.txt': 'old\n' } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.equal((await s.files()).get('data.txt'), 'new\n');
    assert.match(run.system(), /Kept: data\.txt/);
  } finally { await s.close(); }
});

test('a text file the person edits during the run is not overwritten; the program version is saved beside it', async () => {
  const s = await setup({ files: {
    'main.py': py('print("ready", flush=True)', 'import time', 'time.sleep(1.5)', 'open("data.txt", "w").write("from program\\n")'),
    'data.txt': 'old\n',
  } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.ready();
    await s.t.ctx.services.sync.writeFile(s.projectId, 'data.txt', 'person edit\n');
    const exit = await run.exit();
    assert.equal(exit.code, 0);
    const files = await s.files();
    assert.equal(files.get('data.txt'), 'person edit\n');
    assert.equal(files.get('data (from run).txt'), 'from program\n');
    assert.match(run.system(), /data \(from run\)\.txt/);
  } finally { await s.close(); }
});

test('a binary file is kept in the linked folder', async () => {
  const pic = Buffer.from(Array.from({ length: 2560 }, (_, i) => i % 256));
  const s = await setup({ folder: { 'base.txt': 'base\n' }, files: { 'main.py': py(`open("plot.png", "wb").write(bytes(${JSON.stringify([...pic])}))`) } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.deepEqual(readFileSync(s.at('plot.png')), pic);
    assert.match(run.system(), /Kept: plot\.png/);
  } finally { await s.close(); }
});

test('a binary file is not kept without a folder, and the line says so by name', async () => {
  const s = await setup({ files: { 'main.py': py('open("plot.png", "wb").write(bytes([137, 80, 78, 71, 0, 1]))') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.equal((await s.files()).has('plot.png'), false);
    assert.match(run.system(), /Not kept: plot\.png: this project has no folder linked, so binary files cannot be kept\./);
  } finally { await s.close(); }
});

test('a changed binary copy is replaced when the disk still matches, and copied beside it when the person changed it', async () => {
  const s = await setup({ folder: { 'pic.bin': Buffer.from([1, 2, 3, 4]) }, files: { 'main.py': py('import time', 'print("ready", flush=True)', 'time.sleep(1.5)', 'open("pic.bin", "wb").write(bytes([9, 9, 9]))') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.ready();
    writeFileSync(s.at('pic.bin'), Buffer.from([5, 5]));
    await run.exit();
    assert.deepEqual(readFileSync(s.at('pic.bin')), Buffer.from([5, 5]), 'the person change is kept');
    assert.deepEqual(readFileSync(s.at('pic (from run).bin')), Buffer.from([9, 9, 9]));
    assert.match(run.system(), /pic \(from run\)\.bin/);
  } finally { await s.close(); }
});

test('a changed binary copy with an unchanged disk is replaced', async () => {
  const s = await setup({ folder: { 'pic.bin': Buffer.from([1, 2, 3, 4]) }, files: { 'main.py': py('open("pic.bin", "wb").write(bytes([9, 9, 9]))') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.deepEqual(readFileSync(s.at('pic.bin')), Buffer.from([9, 9, 9]));
    assert.equal(existsSync(s.at('pic (from run).bin')), false);
  } finally { await s.close(); }
});

test('a program can read the folder binary files, and .git and node_modules are not copied in', async () => {
  const s = await setup({ folder: { 'data.bin': Buffer.from('hello binary'), '.git/config': 'x', 'node_modules/a.js': 'y' }, files: {} });
  try {
    await s.t.ctx.services.sync.writeFile(s.projectId, 'main.py', py('print(len(open("data.bin", "rb").read()))', 'import os', 'print(sorted(n for n in os.listdir(".") if not n.startswith(".")))'));
    const run = await start(s, s.owner.token, 'main.py');
    const exit = await run.exit();
    assert.equal(exit.code, 0);
    assert.match(run.output(), /^12\n\['data\.bin', 'main\.py'\]/m, run.output());
  } finally { await s.close(); }
});

test('a link inside the run folder that points outside is not followed and not kept', async () => {
  const s = await setup({ files: { 'main.py': py('import os', 'os.symlink("/etc/hostname", "link.txt")', 'os.symlink("/etc", "etcdir")', 'open("real.txt", "w").write("ok")') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    const files = await s.files();
    assert.equal(files.get('real.txt'), 'ok');
    assert.equal(files.has('link.txt'), false);
    assert.equal(files.has('etcdir'), false);
    assert.match(run.system(), /Not kept: link\.txt: it is a link\./);
  } finally { await s.close(); }
});

test('an illegal file name is not kept, with the reason', async () => {
  const s = await setup({ files: { 'main.py': py('open("a\\\\b.txt", "w").write("x")', 'open("fine.txt", "w").write("y")') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    const files = await s.files();
    assert.equal(files.get('fine.txt'), 'y');
    assert.equal([...files.keys()].some((k) => k.includes('\\')), false);
    assert.match(run.system(), /Not kept: a\\b\.txt: illegal name\./);
  } finally { await s.close(); }
});

test('at most 100 files are kept, and the rest are named as not kept', async () => {
  const s = await setup({ files: { 'main.py': py('for i in range(105):', '    open("f%03d.txt" % i, "w").write("x")') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    const names = [...(await s.files()).keys()].filter((k) => /^f\d{3}\.txt$/.test(k));
    assert.equal(names.length, 100);
    assert.match(run.system(), /Not kept: 5 more files: over the limit of 100 files\./);
  } finally { await s.close(); }
});

test('a text file over 1 MB goes to the linked folder; without a folder it is named as not kept', async () => {
  const main = { 'main.py': py('open("big.txt", "w").write("x" * 1500000)') };
  for (const folder of [{ 'keep.txt': 'x' }, null]) {
    const s = await setup({ folder, files: main });
    try {
      const run = await start(s, s.owner.token, 'main.py');
      await run.exit();
      assert.equal((await s.files()).has('big.txt'), false, 'too big for the project');
      if (folder) {
        assert.equal(readFileSync(s.at('big.txt')).length, 1500000);
        assert.match(run.system(), /^Kept: big\.txt$/m);
      } else assert.match(run.system(), /Not kept: big\.txt: over 1 MB\./);
    } finally { await s.close(); }
  }
});

test('a folder with many pictures or a huge video still runs, and the video is not read', async () => {
  const s = await setup({ folder: { 'a.png': Buffer.alloc(4_000_000), 'b.png': Buffer.alloc(4_000_000) }, files: { 'main.py': py('import os', 'print(os.path.getsize("b.png"), os.path.exists("film.mp4"))') } });
  try {
    truncateSync(writeFileSync(s.at('film.mp4'), '') ?? s.at('film.mp4'), 1_500_000_000); // sparse: takes no real space
    const before = process.memoryUsage().rss;
    const run = await start(s, s.owner.token, 'main.py');
    assert.equal((await run.exit()).code, 0);
    assert.match(run.output(), /4000000 False/);
    assert.ok(process.memoryUsage().rss - before < 400_000_000, 'the video was not loaded');
  } finally { await s.close(); }
});

test('a run over the total cap keeps what fits and names the rest', async () => {
  const s = await setup({ folder: { 'keep.txt': 'x' }, files: { 'main.py': py(
    'for n in ("a.bin", "b.bin", "c.bin"):',
    '    open(n, "wb").write(bytes(40 * 1024 * 1024))',
  ) } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.equal(existsSync(s.at('a.bin')), true);
    assert.equal(existsSync(s.at('b.bin')), true);
    assert.equal(existsSync(s.at('c.bin')), false);
    assert.match(run.system(), /Not kept: c\.bin: the files of this run are over 100 MB in all\./);
  } finally { await s.close(); }
});

test('a stopped program keeps the files it wrote before it was stopped', async () => {
  const s = await setup({ files: { 'main.py': py('open("partial.txt", "w").write("half")', 'print("ready", flush=True)', 'import time', 'time.sleep(30)') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.ready();
    run.kill();
    await run.exit();
    assert.equal((await s.files()).get('partial.txt'), 'half');
    assert.match(run.system(), /Kept: partial\.txt/);
  } finally { await s.close(); }
});

test('a C compile result is not kept, but the file the program writes is', async () => {
  const c = [
    '#include <stdio.h>',
    'int main(void) {',
    '  FILE *f = fopen("out.txt", "w");',
    '  fputs("from c\\n", f);',
    '  fclose(f);',
    '  puts("done");',
    '  return 0;',
    '}',
    '',
  ].join('\n');
  const s = await setup({ files: { 'main.c': c } });
  try {
    const run = await start(s, s.owner.token, 'main.c');
    const exit = await run.exit();
    assert.equal(exit.code, 0, JSON.stringify(exit));
    const files = await s.files();
    assert.equal(files.get('out.txt'), 'from c\n');
    assert.equal(files.has('main'), false);
    assert.match(run.system(), /Kept: out\.txt/);
    assert.doesNotMatch(run.system(), /main/);
  } finally { await s.close(); }
});

test('a person who lost the Editor role during the run keeps nothing', async () => {
  const s = await setup({ files: { 'main.py': py('print("ready", flush=True)', 'import time', 'time.sleep(1.5)', 'open("out.csv", "w").write("x")') } });
  try {
    const ed = makeUser(s.t.ctx.db, 'Editor');
    addMember(s.t.ctx.db, s.projectId, ed.user.id, 'Editor');
    const run = await start(s, ed.token, 'main.py');
    await run.ready();
    s.t.ctx.db.prepare("UPDATE members SET role = 'Viewer' WHERE project_id = ? AND user_id = ?").run(s.projectId, ed.user.id);
    await run.exit();
    assert.equal((await s.files()).has('out.csv'), false);
    assert.match(run.system(), /Not kept: out\.csv: you no longer have the Editor role on this project\./);
  } finally { await s.close(); }
});

test('an unnamed file never writes back its staged main copy or the Untitled name', async () => {
  const s = await setup({ files: { 'Untitled-1': py('open("main.py", "w").write("from the unnamed run")') } });
  try {
    const run = await start(s, s.owner.token, 'Untitled-1', { language: 'python' });
    await run.exit();
    const files = await s.files();
    assert.equal(files.has('main.py'), false);
    assert.equal(files.get('Untitled-1'), py('open("main.py", "w").write("from the unnamed run")'));
    assert.match(run.system(), /Not kept: main\.py: it is the copy made to run an unnamed file\./);
  } finally { await s.close(); }
});

test('cache and hidden top folders the run makes are left out without a line', async () => {
  const s = await setup({ files: { 'main.py': py(
    'import os',
    'os.makedirs("__pycache__"); open("__pycache__/x.pyc", "wb").write(b"1")',
    'os.makedirs(".cache"); open(".cache/y", "w").write("2")',
    'os.makedirs("node_modules"); open("node_modules/z.js", "w").write("3")',
    'open("kept.txt", "w").write("k")',
  ) } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    const names = [...(await s.files()).keys()].sort();
    assert.deepEqual(names, ['kept.txt', 'main.py']);
    assert.doesNotMatch(run.system(), /Not kept/);
    assert.match(run.system(), /Kept: kept\.txt/);
  } finally { await s.close(); }
});

test('nothing is printed when the run wrote nothing', async () => {
  const s = await setup({ files: { 'main.py': py('print("hi")') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.equal(run.system(), '');
  } finally { await s.close(); }
});

test('a file the program deleted stays in the project', async () => {
  const s = await setup({ files: { 'main.py': py('import os', 'os.remove("keep.txt")'), 'keep.txt': 'still here\n' } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    assert.equal((await s.files()).get('keep.txt'), 'still here\n');
  } finally { await s.close(); }
});

test('a program that writes an Untitled-N name is not kept', async () => {
  const s = await setup({ files: { 'main.py': py('open("Untitled-5", "w").write("x")', 'open("ok.txt", "w").write("y")') } });
  try {
    const run = await start(s, s.owner.token, 'main.py');
    await run.exit();
    const files = await s.files();
    assert.equal(files.has('Untitled-5'), false);
    assert.equal(files.get('ok.txt'), 'y');
    assert.match(run.system(), /Not kept: Untitled-5: an unnamed file is never saved from a run\./);
  } finally { await s.close(); }
});
