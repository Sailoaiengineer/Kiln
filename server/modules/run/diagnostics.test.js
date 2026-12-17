// Parser tests. Every case runs the real toolchain on a broken snippet (via planRun) and parses its output,
// so the formats are genuine. Cases for a missing toolchain are skipped.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { availability, planRun } from './languages.js';
import { parseDiagnostics } from './diagnostics.js';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const available = Object.fromEntries((await availability()).map((l) => [l.id, l.available]));

// Writes the project files into a fresh dir and runs the planned steps like the sandbox does.
function runPlan(languageId, files, entry, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-diag-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  mkdirSync(join(dir, '.tmp'));
  dirs.push(dir);
  const plan = planRun(languageId, entry, Object.keys(files), args);
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: join(dir, '.tmp'),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'),
    ...plan.env,
  };
  let output = '';
  for (const s of plan.steps) {
    const r = spawnSync(s.cmd[0], s.cmd.slice(1), { cwd: dir, env, encoding: 'utf8', timeout: s.timeoutMs });
    output += r.stdout + r.stderr;
    if (r.status !== 0) break;
  }
  return { dir, output };
}

const find = (list, file, line) => list.find((d) => d.file === file && d.line === line);

test('C: gcc error with line and column', { skip: !available.c && 'gcc not installed' }, () => {
  const { dir, output } = runPlan('c', { 'main.c': 'int main(void) {\n  int x = ;\n  return 0;\n}\n' }, 'main.c');
  assert.deepEqual(find(parseDiagnostics('c', output, dir), 'main.c', 2), {
    file: 'main.c', line: 2, column: 11, severity: 'error', message: "expected expression before ';' token",
  });
});

test('C: fatal include error without a column in the workdir', { skip: !available.c && 'gcc not installed' }, () => {
  const { dir, output } = runPlan('c', { 'main.c': '#include "nope.h"\nint main(void) { return 0; }\n' }, 'main.c');
  const [d] = parseDiagnostics('c', output, dir);
  assert.equal(d.file, 'main.c');
  assert.equal(d.line, 1);
  assert.equal(d.severity, 'error');
  assert.match(d.message, /nope\.h: No such file or directory/);
});

test('C: absolute paths inside the workdir become project-relative', { skip: !available.c && 'gcc not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-diag-'));
  writeFileSync(join(dir, 'util.c'), 'int f(void) { return ; }\n');
  // gcc prints the path as given, so passing the absolute path reproduces what a sandbox run can show
  const r = spawnSync('gcc', ['-c', '-fdiagnostics-color=never', join(dir, 'util.c'), '-o', join(dir, 'u.o')], { encoding: 'utf8' });
  assert.ok(r.stderr.includes(`${join(dir, 'util.c')}:1:`), 'compiler printed the absolute path');
  assert.equal(parseDiagnostics('c', r.stderr, dir)[0].file, 'util.c');
  rmSync(dir, { recursive: true, force: true });
});

test('C++: undeclared name reports the right line', { skip: !available.cpp && 'g++ not installed' }, () => {
  const { dir, output } = runPlan('cpp', { 'main.cpp': '#include <iostream>\nint main() {\n  std::cout << nope;\n}\n' }, 'main.cpp');
  const d = find(parseDiagnostics('cpp', output, dir), 'main.cpp', 3);
  assert.equal(d?.severity, 'error');
  assert.match(d.message, /'nope' was not declared/);
});

test('Rust: rustc error with line and column', { skip: !available.rust && 'rustc not installed' }, () => {
  const { dir, output } = runPlan('rust', { 'main.rs': 'fn main() {\n    let x: i32 = "s";\n}\n' }, 'main.rs');
  assert.deepEqual(parseDiagnostics('rust', output, dir), [{ file: 'main.rs', line: 2, column: 18, severity: 'error', message: 'mismatched types' }]);
});

test('Rust: a warning from a program that still compiles', { skip: !available.rust && 'rustc not installed' }, () => {
  const { dir, output } = runPlan('rust', { 'main.rs': 'fn main() {\n    let unused = 1;\n}\n' }, 'main.rs');
  const [d] = parseDiagnostics('rust', output, dir);
  assert.equal(d.severity, 'warning');
  assert.equal(d.file, 'main.rs');
  assert.equal(d.line, 2);
});

test('Go: build error, then a runtime panic reported from the project frame', { skip: !available.go && 'go not installed' }, () => {
  const bad = { 'main.go': 'package main\n\nfunc main() {\n\tvar x int = "s"\n\t_ = x\n}\n' };
  const compile = runPlan('go', bad, 'main.go');
  assert.deepEqual(parseDiagnostics('go', compile.output, compile.dir)[0], {
    file: 'main.go', line: 4, column: 14, severity: 'error', message: 'cannot use "s" (untyped string constant) as int value in variable declaration',
  });
  const panic = runPlan('go', { 'main.go': 'package main\n\nfunc main() {\n\tpanic("boom")\n}\n' }, 'main.go');
  assert.deepEqual(parseDiagnostics('go', panic.output, panic.dir), [{ file: 'main.go', line: 4, column: 1, severity: 'error', message: 'boom' }]);
});

test('Java: javac error with column from the caret, and a packaged path kept relative', { skip: !available.java && 'javac not installed' }, () => {
  const { dir, output } = runPlan('java', { 'Main.java': 'public class Main {\n  public static void main(String[] a) {\n    int x = 1\n  }\n}\n' }, 'Main.java');
  assert.deepEqual(parseDiagnostics('java', output, dir), [{ file: 'Main.java', line: 3, column: 14, severity: 'error', message: "';' expected" }]);
  const pkg = runPlan('java', { 'src/app/Main.java': 'package app;\npublic class Main {\n  void f() { int x = 1 }\n}\n' }, 'src/app/Main.java');
  assert.equal(parseDiagnostics('java', pkg.output, pkg.dir)[0].file, 'src/app/Main.java');
});

test('Python: innermost project frame wins over stdlib frames', { skip: !available.python && 'python3 not installed' }, () => {
  const { dir, output } = runPlan('python', { 'main.py': 'import json\nprint("hello")\n\ndef f():\n    json.loads("{")\nf()\n' }, 'main.py');
  const [d] = parseDiagnostics('python', output, dir);
  assert.equal(d.file, 'main.py');
  assert.equal(d.line, 5);
  assert.match(d.message, /^json\.decoder\.JSONDecodeError: Expecting property name/);
});

test('Python: exception raised in an imported project module reports that module', { skip: !available.python && 'python3 not installed' }, () => {
  const { dir, output } = runPlan('python', { 'main.py': 'import helper\nhelper.boom()\n', 'helper.py': 'def boom():\n    raise ValueError("bad")\n' }, 'main.py');
  assert.deepEqual(parseDiagnostics('python', output, dir), [{ file: 'helper.py', line: 2, column: 1, severity: 'error', message: 'ValueError: bad' }]);
});

test('Python: SyntaxError has no Traceback header and still reports the line', { skip: !available.python && 'python3 not installed' }, () => {
  const { dir, output } = runPlan('python', { 'main.py': 'x = 1\nprint("a"\n' }, 'main.py');
  assert.deepEqual(parseDiagnostics('python', output, dir), [{ file: 'main.py', line: 2, column: 1, severity: 'error', message: "SyntaxError: '(' was never closed" }]);
});

test('Node: uncaught throw reports the throw site, not node internals', { skip: !available.javascript && 'node not installed' }, () => {
  const { dir, output } = runPlan('javascript', { 'main.js': 'function f() { throw new Error("boom") }\nf()\n' }, 'main.js');
  const list = parseDiagnostics('javascript', output, dir);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { file: 'main.js', line: 1, column: 16, severity: 'error', message: 'Error: boom' });
});

test('Node: error thrown inside a required project module names that module', { skip: !available.javascript && 'node not installed' }, () => {
  const { dir, output } = runPlan('javascript', { 'main.js': 'require("./lib.js")\n', 'lib.js': '\nthrow new TypeError("nope")\n' }, 'main.js');
  assert.deepEqual(parseDiagnostics('javascript', output, dir), [{ file: 'lib.js', line: 2, column: 1, severity: 'error', message: 'TypeError: nope' }]);
});

test('Node: SyntaxError gives the line from the source header', { skip: !available.javascript && 'node not installed' }, () => {
  const { dir, output } = runPlan('javascript', { 'main.js': 'console.log(1)\nconst y = (;\n' }, 'main.js');
  const [d] = parseDiagnostics('javascript', output, dir);
  assert.equal(d.file, 'main.js');
  assert.equal(d.line, 2);
  assert.equal(d.message, "SyntaxError: Unexpected token ';'");
});

test('Node ESM: file:// frames are mapped to project paths', { skip: !available.javascript && 'node not installed' }, () => {
  const { dir, output } = runPlan('javascript', { 'm.mjs': 'throw new Error("boom")\n' }, 'm.mjs');
  assert.deepEqual(parseDiagnostics('javascript', output, dir), [{ file: 'm.mjs', line: 1, column: 7, severity: 'error', message: 'Error: boom' }]);
});

test('TypeScript: strip-only mode rejects an enum and names its line', { skip: !available.typescript && 'node 22.6+ not installed' }, () => {
  const { dir, output } = runPlan('typescript', { 'main.ts': 'const a = 1;\nenum E { A }\n' }, 'main.ts');
  const [d] = parseDiagnostics('typescript', output, dir);
  assert.equal(d.file, 'main.ts');
  assert.equal(d.line, 2);
  assert.match(d.message, /SyntaxError \[ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX\]: TypeScript enum/);
});

test('Ruby: runtime error keeps only the top line, not the backtrace', { skip: !available.ruby && 'ruby not installed' }, () => {
  const { dir, output } = runPlan('ruby', { 'main.rb': 'def f\n  raise "boom"\nend\nf\n' }, 'main.rb');
  assert.deepEqual(parseDiagnostics('ruby', output, dir), [{ file: 'main.rb', line: 2, column: 1, severity: 'error', message: 'boom (RuntimeError)' }]);
});

test('Ruby: syntax error line', { skip: !available.ruby && 'ruby not installed' }, () => {
  const { dir, output } = runPlan('ruby', { 'main.rb': 'puts "a"\ndef f(\n  puts 1\n' }, 'main.rb');
  const list = parseDiagnostics('ruby', output, dir);
  assert.ok(list.some((d) => d.file === 'main.rb' && d.line === 3 && d.severity === 'error'), JSON.stringify(list));
});

test('PHP: parse error reports its line', { skip: !available.php && 'php not installed' }, () => {
  const { dir, output } = runPlan('php', { 'main.php': '<?php\necho "a"\necho "b";\n' }, 'main.php');
  assert.deepEqual(parseDiagnostics('php', output, dir), [{ file: 'main.php', line: 3, column: 1, severity: 'error', message: 'syntax error, unexpected token "echo", expecting "," or ";"' }]);
});

test('PHP: uncaught exception reports its throw line', { skip: !available.php && 'php not installed' }, () => {
  const { dir, output } = runPlan('php', { 'main.php': '<?php\nfunction f() { throw new Exception("boom"); }\nf();\n' }, 'main.php');
  assert.deepEqual(parseDiagnostics('php', output, dir), [{ file: 'main.php', line: 2, column: 1, severity: 'error', message: 'Uncaught Exception: boom' }]);
});

test('Bash: syntax error and command not found', { skip: !available.bash && 'bash not installed' }, () => {
  const syn = runPlan('bash', { 'main.sh': 'echo hi\nfi\n' }, 'main.sh');
  assert.deepEqual(parseDiagnostics('bash', syn.output, syn.dir), [{ file: 'main.sh', line: 2, column: 1, severity: 'error', message: "syntax error near unexpected token `fi'" }]);
  const run = runPlan('bash', { 'main.sh': 'echo start\nfoo_missing_cmd\n' }, 'main.sh');
  assert.deepEqual(parseDiagnostics('bash', run.output, run.dir), [{ file: 'main.sh', line: 2, column: 1, severity: 'error', message: 'foo_missing_cmd: command not found' }]);
});

// Pure logic: no toolchain needed.
test('unknown language, empty output and a lookup on a prototype key give no diagnostics', () => {
  assert.deepEqual(parseDiagnostics('cobol', 'x.cob:1: error: y'), []);
  assert.deepEqual(parseDiagnostics('python', ''), []);
  assert.deepEqual(parseDiagnostics('constructor', 'x'), []);
});

test('paths outside the project are dropped and ./ is stripped', () => {
  const out = [
    '/usr/lib/python3/json/decoder.py:1: error: nope',
    './main.c:4:2: error: boom',
    '/work/run/main.c:5:2: warning: w',
    '<frozen runpy>:9: error: x',
  ].join('\n');
  assert.deepEqual(parseDiagnostics('c', out, '/work/run'), [
    { file: 'main.c', line: 4, column: 2, severity: 'error', message: 'boom' },
    { file: 'main.c', line: 5, column: 2, severity: 'warning', message: 'w' },
  ]);
});

test('output is capped at 100 diagnostics and duplicates removed', () => {
  const many = Array.from({ length: 150 }, (_, i) => `main.c:${i + 1}:1: error: e`).join('\n');
  assert.equal(parseDiagnostics('c', many).length, 100);
  const twice = 'main.c:1:1: error: same\nmain.c:1:1: error: same';
  assert.equal(parseDiagnostics('c', twice).length, 1);
});
