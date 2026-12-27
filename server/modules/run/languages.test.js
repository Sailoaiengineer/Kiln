// Run plans, detection and availability, plus a real matrix: for every installed toolchain, hello world,
// stdin echo, a broken file (must give a diagnostic on the right line) and a runtime failure (non-zero exit).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LANGUAGES, availability, detectLanguage, planRun, stageUnnamed } from './languages.js';
import { parseDiagnostics } from './diagnostics.js';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const available = Object.fromEntries((await availability()).map((l) => [l.id, l.available]));

const cmds = (plan) => plan.steps.map((s) => s.cmd);

describe('detectLanguage', () => {
  test('maps extensions and gives null for unknown files', () => {
    assert.equal(detectLanguage('src/main.py'), 'python');
    assert.equal(detectLanguage('a.mjs'), 'javascript');
    assert.equal(detectLanguage('a.ts'), 'typescript');
    assert.equal(detectLanguage('lib.rs'), 'rust');
    assert.equal(detectLanguage('x.c'), 'c');
    assert.equal(detectLanguage('x.cc'), 'cpp');
    assert.equal(detectLanguage('main.go'), 'go');
    assert.equal(detectLanguage('Main.java'), 'java');
    assert.equal(detectLanguage('x.rb'), 'ruby');
    assert.equal(detectLanguage('x.php'), 'php');
    assert.equal(detectLanguage('run.sh'), 'bash');
    assert.equal(detectLanguage('README.md'), null);
    assert.equal(detectLanguage('Makefile'), null);
  });

  test('maps the added languages, lowercasing the extension (so .R is .r)', () => {
    assert.equal(detectLanguage('Program.cs'), 'csharp');
    assert.equal(detectLanguage('script.fsx'), 'fsharp');
    assert.equal(detectLanguage('App.kt'), 'kotlin');
    assert.equal(detectLanguage('build.kts'), 'kotlin');
    assert.equal(detectLanguage('main.swift'), 'swift');
    assert.equal(detectLanguage('main.dart'), 'dart');
    assert.equal(detectLanguage('x.lua'), 'lua');
    assert.equal(detectLanguage('x.pl'), 'perl');
    assert.equal(detectLanguage('analysis.R'), 'r');
    assert.equal(detectLanguage('Main.hs'), 'haskell');
    assert.equal(detectLanguage('x.exs'), 'elixir');
    assert.equal(detectLanguage('x.ex'), 'elixir');
    assert.equal(detectLanguage('x.erl'), 'erlang');
    assert.equal(detectLanguage('x.jl'), 'julia');
    assert.equal(detectLanguage('x.zig'), 'zig');
    assert.equal(detectLanguage('schema.sql'), 'sql');
    assert.equal(detectLanguage('x.clj'), 'clojure');
    assert.equal(detectLanguage('x.groovy'), 'groovy');
    assert.equal(detectLanguage('x.ml'), 'ocaml');
    assert.equal(detectLanguage('x.nim'), 'nim');
    assert.equal(detectLanguage('x.cr'), 'crystal');
    assert.equal(detectLanguage('x.f90'), 'fortran');
    assert.equal(detectLanguage('x.FOR'), 'fortran');
    assert.equal(detectLanguage('x.ps1'), 'powershell');
    assert.equal(detectLanguage('x.rkt'), 'racket');
    assert.equal(detectLanguage('x.prolog'), 'prolog');
    assert.equal(detectLanguage('x.p'), null); // Pascal, not Prolog
  });

  test('no extension belongs to two languages', () => {
    const seen = new Map();
    for (const l of LANGUAGES) {
      for (const e of l.extensions) {
        assert.equal(e, e.toLowerCase(), `${l.id}: ${e} must be lowercase (ext() lowercases the file name)`);
        assert.ok(!seen.has(e), `${e} is in ${l.id} and ${seen.get(e)}`);
        seen.set(e, l.id);
      }
    }
  });

  test('a header is C++ only when the project has C++ sources', () => {
    assert.equal(detectLanguage('util.h'), 'c');
    assert.equal(detectLanguage('util.h', ['main.cpp']), 'cpp');
    assert.equal(detectLanguage('util.h', new Map([['main.c', '']])), 'c');
  });
});

describe('stageUnnamed', () => {
  test('names the copy for its language and keeps a taken name free', () => {
    const files = new Map([['Untitled-1', 'print(1)'], ['main.py', 'print(2)']]);
    const s = stageUnnamed('python', 'Untitled-1', files);
    assert.equal(s.entry, 'main2.py');
    assert.equal(s.files.get('main2.py'), 'print(1)');
    assert.equal(s.files.get('main.py'), 'print(2)');
    assert.equal(s.files.has('Untitled-1'), false);
    assert.equal(files.has('main2.py'), false, 'the project map is not changed');
  });

  test('Java takes the public class name, and a project file with that name is left out', () => {
    const files = new Map([['Untitled-1', 'public class Hello { public static void main(String[] a) { new Other(); } }'], ['Hello.java', 'class Old {}'], ['Other.java', 'class Other {}']]);
    const s = stageUnnamed('java', 'Untitled-1', files);
    assert.equal(s.entry, 'Hello.java');
    assert.deepEqual([...s.files.keys()].sort(), ['Hello.java', 'Other.java']);
    assert.equal(s.files.get('Hello.java'), files.get('Untitled-1'));
  });

  test('C keeps a helper .c file, but leaves out a .c file with its own main, and keeps headers and other kinds', () => {
    const files = new Map([['Untitled-1', '#include "util.h"\nint main(void){return twice(2);}'], ['helper.c', 'int twice(int x){return 2*x;}'], ['other.c', 'int main(void){return 0;}'], ['util.h', ''], ['notes.txt', '']]);
    const s = stageUnnamed('c', 'Untitled-1', files);
    assert.equal(s.entry, 'main.c');
    assert.deepEqual([...s.files.keys()].sort(), ['helper.c', 'main.c', 'notes.txt', 'util.h']);
  });

  test('a quick program that uses no other file is built alone, so a broken file elsewhere cannot stop it', () => {
    const kept = (id, text, other) => [...stageUnnamed(id, 'Untitled-1', new Map([['Untitled-1', text], [other, 'broken (']])).files.keys()].includes(other);
    assert.equal(kept('c', '#include <stdio.h>\nint main(void){puts("hi");}', 'lib.c'), false);
    assert.equal(kept('cpp', 'int main(){}', 'lib.cpp'), false);
    assert.equal(kept('go', 'package main\nfunc main() {}', 'lib.go'), false);
    assert.equal(kept('java', 'class Main { public static void main(String[] a) {} }', 'Lib.java'), false);
    assert.equal(kept('kotlin', 'fun main() {}', 'Lib.kt'), false);
    assert.equal(kept('python', 'print(1)', 'lib.py'), true);
  });

  test('Go leaves out a same-folder file with its own main, and keeps a helper with no main', () => {
    const files = new Map([['Untitled-1', 'package main\nfunc main() { greet() }'], ['helper.go', 'package main\nfunc greet() {}'], ['old.go', 'package main\nfunc main() {}']]);
    const s = stageUnnamed('go', 'Untitled-1', files);
    assert.deepEqual([...s.files.keys()].sort(), ['helper.go', 'main.go']);
  });
});

describe('planRun', () => {
  test('every language has a plan, an image and a probe', () => {
    assert.equal(LANGUAGES.length, 34);
    for (const l of LANGUAGES) {
      assert.match(l.image, /^[\w./-]+:[\w.-]+$/, l.id);
      const plan = planRun(l.id, `main${l.extensions[0]}`, [`main${l.extensions[0]}`]);
      assert.ok(plan.steps.length >= 1 && plan.steps.at(-1).label === 'run', l.id);
      assert.equal(plan.image, l.image);
    }
  });

  test('rejects a bad language, entry or args at the boundary', () => {
    assert.throws(() => planRun('cobol', 'x.cob', []), /no run plan/);
    for (const entry of ['../x.py', '/abs/x.py', '-x.py', 'a//b.py', 'x.c', '']) {
      assert.throws(() => planRun('python', entry, []), /invalid entry/, entry);
    }
    assert.throws(() => planRun('python', 'x.py', [], 'nope'), /args must be an array/);
    assert.throws(() => planRun('python', 'x.py', [], [1]), /args must be an array/);
  });

  test('python runs unbuffered with no bytecode files', () => {
    const plan = planRun('python', 'app/main.py', ['app/main.py'], ['--flag', 'x']);
    assert.deepEqual(cmds(plan), [['python3', '-u', 'app/main.py', '--flag', 'x']]);
    assert.deepEqual(plan.env, { PYTHONDONTWRITEBYTECODE: '1' });
  });

  test('typescript uses node strip-types, javascript is plain node', () => {
    assert.deepEqual(cmds(planRun('typescript', 'a.ts', [])), [['node', '--experimental-strip-types', '--no-warnings', 'a.ts']]);
    assert.deepEqual(cmds(planRun('javascript', 'a.js', [])), [['node', 'a.js']]);
  });

  test('c compiles every .c file, entry included, then links -lm and runs ./main', () => {
    const plan = planRun('c', 'main.c', ['main.c', 'util.c', 'README.md', 'lib/x.c']);
    const [compile, run] = plan.steps;
    assert.deepEqual(compile.cmd, ['gcc', '-std=c17', '-O1', '-Wall', '-fdiagnostics-color=never', 'main.c', 'util.c', 'lib/x.c', '-o', 'main', '-lm']);
    assert.equal(compile.timeoutMs, 30_000);
    assert.deepEqual(run.cmd, ['./main']);
    assert.equal(run.timeoutMs, 10_000);
  });

  test('c entry is compiled even when the file list omits it', () => {
    assert.deepEqual(planRun('c', 'main.c', []).steps[0].cmd.filter((x) => x.endsWith('.c')), ['main.c']);
  });

  test('cpp compiles .cpp, .cc and .cxx with c++20', () => {
    const cmd = planRun('cpp', 'a.cpp', ['a.cpp', 'b.cc', 'c.cxx', 'd.c']).steps[0].cmd;
    assert.deepEqual(cmd.slice(0, 3), ['g++', '-std=c++20', '-O1']);
    assert.deepEqual(cmd.filter((x) => x.endsWith('.cpp') || x.endsWith('.cc') || x.endsWith('.cxx') || x.endsWith('.c')), ['a.cpp', 'b.cc', 'c.cxx']);
  });

  test('go with go.mod builds the entry package directory', () => {
    const root = planRun('go', 'main.go', ['go.mod', 'main.go', 'util.go']);
    assert.deepEqual(root.steps[0].cmd, ['go', 'build', '-o', 'main', '.']);
    const nested = planRun('go', 'cmd/app/main.go', ['go.mod', 'cmd/app/main.go']);
    assert.deepEqual(nested.steps[0].cmd, ['go', 'build', '-o', 'main', './cmd/app']);
    assert.deepEqual(root.env, { GOFLAGS: '-mod=mod', GOTOOLCHAIN: 'local', GOPROXY: 'off', CGO_ENABLED: '0' });
    assert.equal(root.steps[0].memMb, null);
  });

  test('go without go.mod builds only the .go files beside the entry, no tests', () => {
    const plan = planRun('go', 'main.go', ['main.go', 'util.go', 'util_test.go', 'sub/x.go']);
    assert.deepEqual(plan.steps[0].cmd, ['go', 'build', '-o', 'main', 'main.go', 'util.go']);
  });

  test('java compiles all sources into out and runs the class from the path under src', () => {
    const plan = planRun('java', 'src/app/Main.java', ['src/app/Main.java', 'src/app/Util.java', 'notes.txt']);
    assert.deepEqual(plan.steps[0].cmd, ['javac', '-encoding', 'UTF-8', '-d', 'out', 'src/app/Main.java', 'src/app/Util.java']);
    assert.deepEqual(plan.steps[1].cmd, ['java', '-Xmx256m', '-XX:+UseSerialGC', '-cp', 'out', 'app.Main']);
    assert.equal(planRun('java', 'Main.java', []).steps[1].cmd.at(-1), 'Main');
  });

  test('ruby loads the file with stdout unbuffered and $0 set for __FILE__ guards', () => {
    const plan = planRun('ruby', 'main.rb', ['main.rb'], ['a']);
    assert.equal(plan.steps[0].cmd[0], 'ruby');
    assert.equal(plan.steps[0].cmd[1], '-e');
    assert.match(plan.steps[0].cmd[2], /\$stdout\.sync = true/);
    assert.deepEqual(plan.steps[0].cmd.slice(3), ['main.rb', 'a']);
  });

  test('bash, php and node run the entry with args after it', () => {
    assert.deepEqual(cmds(planRun('bash', 'run.sh', [], ['x y'])), [['bash', 'run.sh', 'x y']]);
    assert.deepEqual(cmds(planRun('php', 'index.php', [])), [['php', 'index.php']]);
  });

  test('dotnet builds one file offline (no apphost, AOT or NuGet source) and runs it with --no-build', () => {
    const [build, run] = planRun('csharp', 'Program.cs', ['Program.cs'], ['a', 'b']).steps;
    assert.deepEqual(build.cmd.slice(0, 2), ['dotnet', 'build']);
    assert.ok(build.cmd.includes('-p:RestoreSources=/usr/share/dotnet/packs') && build.cmd.includes('-p:UseAppHost=false'));
    assert.equal(build.timeoutMs, 60_000);
    assert.deepEqual(run.cmd.slice(0, 3), ['dotnet', 'run', '--no-build']);
    assert.deepEqual(run.cmd.slice(-3), ['Program.cs', 'a', 'b']);
  });

  test('fsharp runs a .fsx script with fsi and the arguments after it', () => {
    assert.deepEqual(cmds(planRun('fsharp', 'x.fsx', [], ['a'])), [['dotnet', 'fsi', '--nologo', 'x.fsx', 'a']]);
  });

  test('kotlin compiles every .kt file into main.jar and runs it; a .kts script runs in one step', () => {
    const jar = planRun('kotlin', 'App.kt', ['App.kt', 'Util.kt', 'notes.txt']);
    assert.deepEqual(jar.steps[0].cmd, ['kotlinc', 'App.kt', 'Util.kt', '-include-runtime', '-d', 'main.jar']);
    assert.deepEqual(jar.steps[1].cmd.slice(-2), ['-jar', 'main.jar']);
    assert.deepEqual(jar.env, { JAVA_OPTS: '-Djansi.tmpdir=/work/.tmp' });
    assert.deepEqual(cmds(planRun('kotlin', 'build.kts', [])), [['kotlinc', '-script', 'build.kts']]);
  });

  test('swift, zig, nim, crystal, haskell and fortran compile the entry to ./main and run it', () => {
    for (const [id, entry] of [['swift', 'main.swift'], ['zig', 'main.zig'], ['nim', 'main.nim'], ['crystal', 'main.cr'], ['haskell', 'Main.hs'], ['fortran', 'main.f90']]) {
      const plan = planRun(id, entry, [entry], ['x']);
      assert.equal(plan.steps.length, 2, id);
      assert.deepEqual(plan.steps[1].cmd, ['./main', 'x'], id);
      assert.ok(plan.steps[0].cmd.some((a) => a === 'main' || a === '-femit-bin=main' || a === '-o:main'), id);
    }
  });

  test('erlang runs through escript, sql through python3 and sqlite on the entry file, ocaml with OPAMROOT set', () => {
    assert.deepEqual(cmds(planRun('erlang', 'main.erl', [], ['a'])), [['escript', 'main.erl', 'a']]);
    const sql = planRun('sql', 'q.sql', []);
    assert.deepEqual(sql.steps[0].cmd.slice(0, 2), ['python3', '-c']);
    assert.match(sql.steps[0].cmd[2], /sqlite3\.complete_statement/);
    assert.deepEqual(sql.steps[0].cmd.slice(3), ['q.sql']);
    assert.deepEqual(planRun('ocaml', 'main.ml', []).env, { OPAMROOT: '/home/opam/.opam' });
  });

  test('a Prolog program is run as a script and so is a babashka (Clojure) file', () => {
    assert.deepEqual(cmds(planRun('prolog', 'main.prolog', [])), [['swipl', '-q', 'main.prolog']]);
    assert.deepEqual(cmds(planRun('clojure', 'core.clj', [])), [['bb', 'core.clj']]);
  });

  test('a Map of files is accepted and only project paths reach the command line', () => {
    const plan = planRun('c', 'main.c', new Map([['main.c', ''], ['-evil.c', ''], ['../up.c', '']]));
    assert.deepEqual(plan.steps[0].cmd.filter((x) => x.endsWith('.c')), ['main.c']);
  });
});

describe('availability', () => {
  test('lists every language with the detected version, and never rejects', async () => {
    const list = await availability();
    assert.deepEqual(list.map((l) => l.id), LANGUAGES.map((l) => l.id));
    for (const l of list) {
      assert.equal(typeof l.available, 'boolean');
      assert.equal(l.available, l.version !== null, l.id);
      assert.ok(Array.isArray(l.extensions) && l.name, l.id);
    }
    assert.ok(list.find((l) => l.id === 'python').available, 'python3 is installed on the test host');
  });

  test('cached: the same promise is returned on each call', () => {
    assert.equal(availability(), availability());
  });
});

// Matrix. Each case: entry file, hello, stdin echo, broken (expect an error on brokenLine), boom (expect non-zero).
const CASES = {
  python: { entry: 'main.py', hello: 'print("hello")', echo: 'print("echo:", input())', broken: 'x = 1\nprint("a"\n', brokenLine: 2, boom: 'raise ValueError("boom")' },
  javascript: {
    entry: 'main.js', hello: 'console.log("hello")', echo: 'process.stdin.once("data", (d) => process.stdout.write("echo: " + d));',
    broken: 'console.log(1)\nconst y = (;\n', brokenLine: 2, boom: 'throw new Error("boom")',
  },
  typescript: {
    entry: 'main.ts', hello: 'const s: string = "hello";\nconsole.log(s);', echo: 'process.stdin.once("data", (d: Buffer) => process.stdout.write("echo: " + d));',
    broken: 'const a = 1;\nenum E { A }\n', brokenLine: 2, boom: 'throw new Error("boom")',
  },
  rust: {
    entry: 'main.rs', hello: 'fn main() { println!("hello"); }',
    echo: 'use std::io::{self, BufRead};\nfn main() { let line = io::stdin().lock().lines().next().unwrap().unwrap(); println!("echo: {}", line); }',
    broken: 'fn main() {\n    let x: i32 = "s";\n}\n', brokenLine: 2, boom: 'fn main() { panic!("boom"); }',
  },
  c: {
    entry: 'main.c', hello: '#include <stdio.h>\nint main(void) { puts("hello"); return 0; }',
    echo: '#include <stdio.h>\nint main(void) { char b[256]; if (fgets(b, sizeof b, stdin)) printf("echo: %s", b); return 0; }',
    broken: 'int main(void) {\n  int x = ;\n  return 0;\n}\n', brokenLine: 2, boom: 'int main(void) { return 3; }',
  },
  cpp: {
    entry: 'main.cpp', hello: '#include <iostream>\nint main() { std::cout << "hello\\n"; }',
    echo: '#include <iostream>\n#include <string>\nint main() { std::string s; std::getline(std::cin, s); std::cout << "echo: " << s << "\\n"; }',
    broken: '#include <iostream>\nint main() {\n  std::cout << nope;\n}\n', brokenLine: 3, boom: '#include <stdexcept>\nint main() { throw std::runtime_error("boom"); }',
  },
  go: {
    entry: 'main.go', hello: 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("hello") }\n',
    echo: 'package main\n\nimport (\n\t"bufio"\n\t"fmt"\n\t"os"\n)\n\nfunc main() {\n\tline, _ := bufio.NewReader(os.Stdin).ReadString(\'\\n\')\n\tfmt.Print("echo: " + line)\n}\n',
    broken: 'package main\n\nfunc main() {\n\tvar x int = "s"\n\t_ = x\n}\n', brokenLine: 4, boom: 'package main\n\nfunc main() { panic("boom") }\n',
  },
  java: {
    entry: 'Main.java', hello: 'public class Main { public static void main(String[] a) { System.out.println("hello"); } }',
    echo: 'import java.io.*;\npublic class Main { public static void main(String[] a) throws IOException { System.out.println("echo: " + new BufferedReader(new InputStreamReader(System.in)).readLine()); } }',
    broken: 'public class Main {\n  public static void main(String[] a) {\n    int x = 1\n  }\n}\n', brokenLine: 3, boom: 'public class Main { public static void main(String[] a) { throw new RuntimeException("boom"); } }',
  },
  ruby: { entry: 'main.rb', hello: 'puts "hello"', echo: 'puts "echo: #{gets}"', broken: 'puts "a"\ndef f(\n  puts 1\n', brokenLine: 3, boom: 'raise "boom"' },
  php: { entry: 'main.php', hello: '<?php echo "hello\\n";', echo: '<?php echo "echo: " . fgets(STDIN);', broken: '<?php\necho "a"\necho "b";\n', brokenLine: 3, boom: '<?php throw new Exception("boom");' },
  bash: { entry: 'main.sh', hello: 'echo hello', echo: 'read line; echo "echo: $line"', broken: 'echo hi\nfi\n', brokenLine: 2, boom: 'exit 3' },
};

// Runs the planned steps in a fresh dir, sequentially, like the sandbox: cwd and HOME are the dir, stdin goes to the last step.
async function runPlan(plan, entryFiles, stdin = '') {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-matrix-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(entryFiles)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  mkdirSync(join(dir, '.tmp'));
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: join(dir, '.tmp'),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'),
    ...plan.env,
  };
  let output = '';
  let last = { code: 0, stdout: '' };
  for (const [i, s] of plan.steps.entries()) {
    last = await spawnStep(s, dir, env, i === plan.steps.length - 1 ? stdin : '');
    output += last.stdout + last.stderr;
    if (last.code !== 0) break;
  }
  return { dir, output, ...last };
}

function spawnStep(step, cwd, env, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(step.cmd[0], step.cmd.slice(1), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), step.timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
    child.stdin.on('error', () => {}); // the child may exit before reading stdin
    child.stdin.end(stdin);
  });
}

describe('matrix: every installed toolchain', () => {
  for (const lang of LANGUAGES.filter((l) => CASES[l.id])) {
    const c = CASES[lang.id];
    test(`${lang.name}`, { skip: !available[lang.id] && `${lang.name} toolchain not installed` }, async () => {
      const file = { [c.entry]: c.hello };
      const hello = await runPlan(planRun(lang.id, c.entry, [c.entry]), file);
      assert.equal(hello.code, 0, `hello failed: ${hello.output}`);
      assert.match(hello.stdout, /hello/);

      const echo = await runPlan(planRun(lang.id, c.entry, [c.entry]), { [c.entry]: c.echo }, 'ping\n');
      assert.equal(echo.code, 0, `echo failed: ${echo.output}`);
      assert.match(echo.stdout, /echo: ping/);

      const broken = await runPlan(planRun(lang.id, c.entry, [c.entry]), { [c.entry]: c.broken });
      assert.notEqual(broken.code, 0, 'broken file ran cleanly');
      const diags = parseDiagnostics(lang.id, broken.output, broken.dir);
      assert.ok(diags.some((d) => d.file === c.entry && d.line === c.brokenLine && d.severity === 'error'),
        `no error on line ${c.brokenLine}: ${JSON.stringify(diags)}\n${broken.output}`);

      const boom = await runPlan(planRun(lang.id, c.entry, [c.entry]), { [c.entry]: c.boom });
      assert.notEqual(boom.code, 0, 'runtime failure exited 0');
    });
  }
});
