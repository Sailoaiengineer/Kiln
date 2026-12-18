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

// Fixtures below are real output from the toolchain images (captured with the program in /work, as the sandbox runs it).
// They need no toolchain on the host, so these run everywhere. Paths outside the project are dropped as usual.
const ws = (lang, out) => parseDiagnostics(lang, out, '/work');

test('C#: dotnet build error with line and column; the restore frame outside the project is dropped', () => {
  const out = [
    '/usr/share/dotnet/sdk/8.0.428/Sdks/Microsoft.NET.Sdk/targets/Microsoft.PackageDependencyResolution.targets(266,5): error NETSDK1004: Assets file \'/work/obj/project.assets.json\' not found. Run a NuGet package restore to generate this file. [/work/app.csproj]',
    '',
    'Build FAILED.',
    '',
    "/work/Program.cs(4,13): error CS1525: Invalid expression term ';' [/work/app.csproj]",
    '    0 Warning(s)',
    '    1 Error(s)',
  ].join('\n');
  assert.deepEqual(ws('csharp', out), [{ file: 'Program.cs', line: 4, column: 13, severity: 'error', message: "Invalid expression term ';'" }]);
});

test('F#: a hint after U+001D is dropped from the message; package warnings are not diagnostics', () => {
  const out = [
    '/work/app.fsproj : warning NU1900: Error occurred while getting package vulnerability data.',
    "/work/Program.fs(2,1): error FS0058: Unexpected syntax or possible incorrect indentation: this token is offside of context started at position (1:1). Try indenting this further.\u001dTo continue using non-conforming indentation, pass the '--strict-indentation-' flag to the compiler. [/work/app.fsproj]",
    "/work/Program.fs(1,9): error FS0583: Unmatched '(' [/work/app.fsproj]",
  ].join('\n');
  assert.deepEqual(ws('fsharp', out), [
    { file: 'Program.fs', line: 2, column: 1, severity: 'error', message: 'Unexpected syntax or possible incorrect indentation: this token is offside of context started at position (1:1). Try indenting this further.' },
    { file: 'Program.fs', line: 1, column: 9, severity: 'error', message: "Unmatched '('" },
  ]);
});

test('Swift: swiftc errors (gcc shape); snippet lines are skipped', () => {
  const out = [
    "main.swift:1:14: error: cannot convert value of type 'String' to specified type 'Int'",
    "1 | let x: Int = \"s\"",
    "  |              `- error: cannot convert value of type 'String' to specified type 'Int'",
    '2 | var y = 1 +',
    '',
    'main.swift:2:1: error: circular reference',
    '3 | print(x, y)',
  ].join('\n');
  assert.deepEqual(ws('swift', out), [
    { file: 'main.swift', line: 1, column: 14, severity: 'error', message: "cannot convert value of type 'String' to specified type 'Int'" },
    { file: 'main.swift', line: 2, column: 1, severity: 'error', message: 'circular reference' },
  ]);
});

test('Dart: capital Error: with file, line and column; the caret line is ignored', () => {
  const out = "bad.dart:2:11: Error: Expected an identifier, but got ';'.\nTry inserting an identifier before ';'.\n  int x = ;\n          ^\n";
  assert.deepEqual(ws('dart', out), [{ file: 'bad.dart', line: 2, column: 11, severity: 'error', message: "Expected an identifier, but got ';'." }]);
});

test('Lua: syntax error and runtime error; the traceback is skipped', () => {
  assert.deepEqual(ws('lua', "lua: syn.lua:2: unexpected symbol near ')'\n"), [{ file: 'syn.lua', line: 2, column: 1, severity: 'error', message: "unexpected symbol near ')'" }]);
  const run = "lua: run.lua:2: boom\nstack traceback:\n\t[C]: in function 'error'\n\trun.lua:2: in local 'f'\n\trun.lua:4: in main chunk\n\t[C]: in ?\n";
  assert.deepEqual(ws('lua', run), [{ file: 'run.lua', line: 2, column: 1, severity: 'error', message: 'boom' }]);
});

test('Perl: compile errors and die, from "msg at file line N."', () => {
  const out = 'syntax error at syn.pl line 3, near "print"\nExecution of syn.pl aborted due to compilation errors.\n';
  assert.deepEqual(ws('perl', out), [{ file: 'syn.pl', line: 3, column: 1, severity: 'error', message: 'syntax error' }]);
  const strict = 'Global symbol "$undeclared" requires explicit package name (did you forget to declare "my $undeclared"?) at strict.pl line 2.\n';
  assert.deepEqual(ws('perl', strict), [{ file: 'strict.pl', line: 2, column: 1, severity: 'error', message: 'Global symbol "$undeclared" requires explicit package name (did you forget to declare "my $undeclared"?)' }]);
  assert.deepEqual(ws('perl', 'boom at die.pl line 2.\n'), [{ file: 'die.pl', line: 2, column: 1, severity: 'error', message: 'boom' }]);
});

test('R: source() gives file:line:col; a plain Rscript error has no position and gives nothing', () => {
  const src = 'Error in source("syn.R") : syn.R:2:9: unexpected \'*\'\n1: x <- 1\n2: y <- x +*\n           ^\nExecution halted\n';
  assert.deepEqual(ws('r', src), [{ file: 'syn.R', line: 2, column: 9, severity: 'error', message: "unexpected '*'" }]);
  assert.deepEqual(ws('r', 'Error: unexpected \'*\' in "y <- x +*"\nExecution halted\n'), []);
});

test('Haskell: GHC message on the next line, bracketed codes dropped; the same line for a parse error', () => {
  const out = [
    '[1 of 2] Compiling Main             ( Bad.hs, Bad.o )',
    'Bad.hs:2:15: error: [GHC-88464]',
    '    Variable not in scope: foo :: t0 -> a0',
    '  |',
    '2 | main = print (foo 1)',
    '  |               ^^^',
    '',
  ].join('\n');
  assert.deepEqual(ws('haskell', out), [{ file: 'Bad.hs', line: 2, column: 15, severity: 'error', message: 'Variable not in scope: foo :: t0 -> a0' }]);
  const parse = 'Parse.hs:4:3: error: [GHC-58481]\n    parse error (possibly incorrect indentation or mismatched brackets)\n';
  assert.deepEqual(ws('haskell', parse), [{ file: 'Parse.hs', line: 4, column: 3, severity: 'error', message: 'parse error (possibly incorrect indentation or mismatched brackets)' }]);
});

test('Elixir 1.17: the message line and the └─ location line, for syntax and compile errors and a warning', () => {
  const syntax = [
    '** (SyntaxError) invalid syntax found on syn2.ex:4:1:',
    '    error: syntax error before: end. "end" is a reserved word in Elixir and therefore its usage is limited.',
    '    │',
    '  4 │ end',
    '    │ ^',
    '    │',
    '    └─ syn2.ex:4:1',
    '    (elixir 1.17.3) lib/code.ex:1491: Code.require_file/2',
  ].join('\n');
  assert.deepEqual(ws('elixir', syntax), [{ file: 'syn2.ex', line: 4, column: 1, severity: 'error', message: 'syntax error before: end. "end" is a reserved word in Elixir and therefore its usage is limited.' }]);
  const compile = '    error: undefined variable "undefined_var"\n    │\n  3 │     undefined_var + 1\n    │     ^^^^^^^^^^^^^\n    │\n    └─ undef.ex:3:5: Bad.f/0\n\n** (CompileError) undef.ex: cannot compile module Bad (errors have been logged)\n';
  assert.deepEqual(ws('elixir', compile), [{ file: 'undef.ex', line: 3, column: 5, severity: 'error', message: 'undefined variable "undefined_var"' }]);
  const warn = '    warning: variable "x" is unused (if the variable is not meant to be used, prefix it with an underscore)\n    │\n  2 │   def f(x) do\n    │         ~\n    │\n    └─ warn.ex:2:9: W.f/1\n';
  assert.deepEqual(ws('elixir', warn), [{ file: 'warn.ex', line: 2, column: 9, severity: 'warning', message: 'variable "x" is unused (if the variable is not meant to be used, prefix it with an underscore)' }]);
});

test('Erlang: file:line:col: msg, and Warning: for warnings', () => {
  const out = "bad.erl:4:12: syntax error before: ','\n%    4|     X = 1 +,\n%     |            ^\n\nunb.erl:4:5: Warning: variable 'X' is unused\n%    4|     X = 1,\n";
  assert.deepEqual(ws('erlang', out), [
    { file: 'bad.erl', line: 4, column: 12, severity: 'error', message: "syntax error before: ','" },
    { file: 'unb.erl', line: 4, column: 5, severity: 'warning', message: "variable 'X' is unused" },
  ]);
});

test('Julia: runtime error at the first project frame; parse error at its # Error @ header', () => {
  const run = 'ERROR: LoadError: UndefVarError: `undefined_thing` not defined in `Main`\nStacktrace:\n [1] f()\n   @ Main /work/run.jl:2\n [2] top-level scope\n   @ /work/run.jl:4\nin expression starting at /work/run.jl:4\n';
  assert.deepEqual(ws('julia', run), [{ file: 'run.jl', line: 2, column: 1, severity: 'error', message: 'UndefVarError: `undefined_thing` not defined in `Main`' }]);
  const parse = 'ERROR: LoadError: ParseError:\n# Error @ /work/syn.jl:2:12\nx = (1 +\nprintln(x)\n#         \n└── ── Expected `)`\nStacktrace:\n [1] top-level scope\n   @ /work/syn.jl:2\nin expression starting at /work/syn.jl:2\n';
  assert.deepEqual(ws('julia', parse), [{ file: 'syn.jl', line: 2, column: 12, severity: 'error', message: 'Expected `)`' }]);
});

test('Zig: gcc shape with a ./ prefix', () => {
  const out = "./bad.zig:5:1: error: expected token ';', found '}'\n}\n^\n";
  assert.deepEqual(ws('zig', out), [{ file: 'bad.zig', line: 5, column: 1, severity: 'error', message: "expected token ';', found '}'" }]);
});

test('Kotlin: kotlinc errors (gcc shape)', () => {
  const out = "bad.kt:3:14: error: expecting ')'\n    println(x\n             ^\nbad.kt:2:18: error: type mismatch: inferred type is String but Int was expected\n";
  assert.deepEqual(ws('kotlin', out), [
    { file: 'bad.kt', line: 3, column: 14, severity: 'error', message: "expecting ')'" },
    { file: 'bad.kt', line: 2, column: 18, severity: 'error', message: 'type mismatch: inferred type is String but Int was expected' },
  ]);
});

test('Groovy: compile errors with the @ line part on the same line or the next', () => {
  const same = 'WARNING: Using incubator modules: jdk.incubator.vector\norg.codehaus.groovy.control.MultipleCompilationErrorsException: startup failed:\n/work/syn.groovy: 3: Unexpected input: \'<EOF>\' @ line 3, column 1.\n1 error\n';
  assert.deepEqual(ws('groovy', same), [{ file: 'syn.groovy', line: 3, column: 1, severity: 'error', message: "Unexpected input: '<EOF>'" }]);
  const next = 'startup failed:\n/work/unres.groovy: 2: unable to resolve class Foo\n @ line 2, column 3.\n     Foo f\n     ^\n';
  assert.deepEqual(ws('groovy', next), [{ file: 'unres.groovy', line: 2, column: 3, severity: 'error', message: 'unable to resolve class Foo' }]);
});

test('OCaml: File header with the start character (1-based), a wrapped message, and a warning', () => {
  const err = 'File "typ.ml", line 1, characters 14-17:\n1 | let x : int = "s"\n                  ^^^\nError: This expression has type "string" but an expression was expected of type\n         "int"\n';
  assert.deepEqual(ws('ocaml', err), [{ file: 'typ.ml', line: 1, column: 15, severity: 'error', message: 'This expression has type "string" but an expression was expected of type "int"' }]);
  const warn = 'File "warn.ml", line 2, characters 6-7:\n2 |   let y = 1 in\n          ^\nWarning 26 [unused-var]: unused variable y.\n';
  assert.deepEqual(ws('ocaml', warn), [{ file: 'warn.ml', line: 2, column: 7, severity: 'warning', message: 'unused variable y.' }]);
  assert.deepEqual(ws('ocaml', 'File "syn.ml", line 3, characters 0-0:\nError: Syntax error\n'), [{ file: 'syn.ml', line: 3, column: 1, severity: 'error', message: 'Syntax error' }]);
});

test('Nim: file(line, col) Error: msg with a 1-based column; the candidates list is ignored', () => {
  const out = "/work/undef.nim(1, 6) Error: undeclared identifier: 'undefinedVar'\ncandidates (edit distance, scope distance); see '--spellSuggest': \n (5, 4): 'defined'\n";
  assert.deepEqual(ws('nim', out), [{ file: 'undef.nim', line: 1, column: 6, severity: 'error', message: "undeclared identifier: 'undefinedVar'" }]);
});

test('Crystal: colour codes are removed; In file:line:col then Error:', () => {
  const out = '\u001b[2mShowing last frame. Use --error-trace for full trace.\u001b[0m\n\nIn \u001b[4mundef.cr:1:6\u001b[0m\n\n\u001b[2m 1 | \u001b[0m\u001b[1mputs undefined_thing\u001b[0m\n          \u001b[32;1m^--------------\u001b[0m\n\u001b[33;1mError: undefined local variable or method \'undefined_thing\' for top-level\u001b[0m\n';
  assert.deepEqual(ws('crystal', out), [{ file: 'undef.cr', line: 1, column: 6, severity: 'error', message: "undefined local variable or method 'undefined_thing' for top-level" }]);
});

test('Fortran: gfortran header with the source below it, then Error: or Warning:', () => {
  const out = "typ.f90:5:24:\n\n    5 |   print *, undefined_var\n      |                        1\nError: Symbol 'undefined_var' at (1) has no IMPLICIT type\ntyp.f90:4:6:\n\n    4 |   x = \"s\"\n      |      1\nError: Cannot convert CHARACTER(1) to INTEGER(4) at (1)\n";
  assert.deepEqual(ws('fortran', out), [
    { file: 'typ.f90', line: 5, column: 24, severity: 'error', message: "Symbol 'undefined_var' at (1) has no IMPLICIT type" },
    { file: 'typ.f90', line: 4, column: 6, severity: 'error', message: 'Cannot convert CHARACTER(1) to INTEGER(4) at (1)' },
  ]);
  const warn = "warn.f90:3:19:\n\n    3 |   integer :: unused\n      |                   1\nWarning: Unused variable 'unused' declared at (1) [-Wunused-variable]\n";
  assert.deepEqual(ws('fortran', warn), [{ file: 'warn.f90', line: 3, column: 19, severity: 'warning', message: "Unused variable 'unused' declared at (1) [-Wunused-variable]" }]);
});

test('PowerShell: NormalView At file:line char:col with the message after the source lines; a runtime error takes the line above', () => {
  const esc = (s) => `\u001b[31;1m${s}\u001b[0m`;
  const syn = [esc('At /work/syn.ps1:1 char:10'), esc('+ $x = (1 +'), esc('+          ~'), esc("You must provide a value expression following the '+' operator.")].join('\n');
  assert.deepEqual(ws('powershell', syn), [{ file: 'syn.ps1', line: 1, column: 10, severity: 'error', message: "You must provide a value expression following the '+' operator." }]);
  const thr = ['boom', 'At /work/thr.ps1:1 char:14', '+ function f { throw "boom" }', '+              ~~~~~~~~~~~~', '+ CategoryInfo          : OperationStopped: (boom:String) [], RuntimeException'].join('\n');
  assert.deepEqual(ws('powershell', thr), [{ file: 'thr.ps1', line: 1, column: 14, severity: 'error', message: 'boom' }]);
  const run = ['You cannot call a method on a null-valued expression.', 'At /work/run.ps1:1 char:1', '+ Write-Output $undefinedVar.Foo.Bar()', '+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~', '+ CategoryInfo          : InvalidOperation: (:) [], RuntimeException'].join('\n');
  assert.deepEqual(ws('powershell', run), [{ file: 'run.ps1', line: 1, column: 1, severity: 'error', message: 'You cannot call a method on a null-valued expression.' }]);
});

test('Racket: file:line:col: msg with a 0-based column; runtime errors have no position', () => {
  const syn = 'syn.rkt:2:0: read-syntax: expected a `)` to close `(`\n  possible cause: indentation suggests a missing `)` before line 3\n  context...:\n';
  assert.deepEqual(ws('racket', syn), [{ file: 'syn.rkt', line: 2, column: 1, severity: 'error', message: 'read-syntax: expected a `)` to close `(`' }]);
  assert.deepEqual(ws('racket', 'undef.rkt:2:11: undefined-thing: unbound identifier\n  in: undefined-thing\n'), [{ file: 'undef.rkt', line: 2, column: 12, severity: 'error', message: 'undefined-thing: unbound identifier' }]);
  assert.deepEqual(ws('racket', 'f: boom\n  context...:\n   body of "/work/run.rkt"\n'), []);
});

test('Prolog: ERROR with a column; a Warning whose message is on the next line; the Thread tag is optional', () => {
  assert.deepEqual(ws('prolog', 'ERROR: [Thread main] /work/syn.pl:1:19: Syntax error: Unexpected end of file\n'), [{ file: 'syn.pl', line: 1, column: 19, severity: 'error', message: 'Syntax error: Unexpected end of file' }]);
  assert.deepEqual(ws('prolog', 'Warning: /work/warn.pl:1:\nWarning:    Singleton variables: [X,Y]\nok\n'), [{ file: 'warn.pl', line: 1, column: 1, severity: 'warning', message: 'Singleton variables: [X,Y]' }]);
  assert.deepEqual(ws('prolog', 'ERROR: [Thread main] /work/undef.pl:1: Initialization goal raised exception:\n'), [{ file: 'undef.pl', line: 1, column: 1, severity: 'error', message: 'Initialization goal raised exception:' }]);
});

test('Clojure: syntax error at (file:line:col) with the message on the next line', () => {
  const read = 'Syntax error reading source at (syn.clj:5:1).\nEOF while reading, starting at line 1\n\nFull report at:\n/tmp/clojure-4494152342924805835.edn\n';
  assert.deepEqual(ws('clojure', read), [{ file: 'syn.clj', line: 5, column: 1, severity: 'error', message: 'EOF while reading, starting at line 1' }]);
  assert.deepEqual(ws('clojure', 'Syntax error compiling at (undef.clj:1:1).\nUnable to resolve symbol: undefined-thing in this context\n'), [{ file: 'undef.clj', line: 1, column: 1, severity: 'error', message: 'Unable to resolve symbol: undefined-thing in this context' }]);
});

test('Scala: scala-cli [error] lines with colour codes; the message is the line after the location', () => {
  const esc = (s) => s.replace(/\[error\]/g, '[\u001b[31merror\u001b[0m]');
  const out = ['\u001b[90mCompiling project (Scala 3.10.1, JVM (17))\u001b[0m', esc('[error] ./Syn.scala:3:16'), esc("[error] ',' or ')' expected, but identifier found"), esc('[error]     val x = (1 +'), esc('[error]                ^'), '\u001b[90mError compiling project\u001b[0m', 'Compilation failed'].join('\n');
  assert.deepEqual(ws('scala', out), [{ file: 'Syn.scala', line: 3, column: 16, severity: 'error', message: "',' or ')' expected, but identifier found" }]);
});

test('no parser for SQL: the sqlite CLI prints no file, so nothing is attributed', () => {
  assert.deepEqual(ws('sql', 'Parse error near line 2: near "SELEC": syntax error\n'), []);
});

test('runtime paths resolve after a long stdout prefix on Unix and Windows', () => {
  const prefix = 'log\n'.repeat(70000);
  for (const [lang, line, path] of [
    ['javascript', 'file:///C:/team%20run/main.js:4\nthrow Error()\n^\nError: bad', 'main.js'],
    ['typescript', 'C:\\team run\\main.ts:4\nthrow Error()\n^\nError: bad', 'main.ts'],
    ['python', '  File "/work/main.py", line 4\nValueError: bad', 'main.py'],
    ['ruby', "/work/main.rb:4:in 'run': bad", 'main.rb'],
  ]) {
    const [d] = parseDiagnostics(lang, prefix + line, line.includes('C:') ? 'C:\\team run' : '/work');
    assert.equal(d?.file, path);
    assert.equal(d.line, 4);
  }
});
