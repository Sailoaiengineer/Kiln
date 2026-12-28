// The docker sandbox against a real daemon. Skipped (with the reason) when `docker info` fails or an image is not pulled.
// Every test checks that no kiln container of this data dir is left behind (docker ps -a, by label).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSandbox, missingImages } from './sandbox.js';
import { LANGUAGES, planRun } from './languages.js';
import { SHELL_IDLE_MS, toolchainsFromImages } from './index.js';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 });
const daemonUp = (() => { try { docker('info', '--format', '{{.ServerVersion}}'); return true; } catch { return false; } })();
const imagePresent = (image) => daemonUp && docker('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}').split('\n').includes(image);
const SKIP = daemonUp ? false : 'docker info failed: no docker daemon reachable';
const IMAGES = ['python:3.12-slim', 'node:22-slim', 'bash:5'];
const missing = IMAGES.filter((i) => !imagePresent(i));
const instanceOf = (dataDir) => createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 16);

// Containers of this data dir still on the daemon (running or stopped).
function leftovers(dataDir) {
  if (!daemonUp) return [];
  return docker('ps', '-a', '--filter', `label=kiln.instance=${instanceOf(dataDir)}`, '--format', '{{.Names}}').split('\n').filter(Boolean);
}

async function waitGone(dataDir, ms = 10000) {
  const end = Date.now() + ms;
  while (leftovers(dataDir).length && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return leftovers(dataDir);
}

async function setup(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-'));
  await chmod(dataDir, 0o755);
  t.after(async () => {
    assert.deepEqual(await waitGone(dataDir), [], 'a kiln container was left behind');
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, sb: createSandbox({ sandbox: 'docker', dataDir }) };
}

// One program in one container. Returns the result plus what it printed, per stream.
async function run(sb, { files = {}, cmd, image = 'python:3.12-slim', timeoutMs = 20000, memMb = null, limits, stdin, onStart }) {
  const out = [];
  const h = sb.run({ files, steps: [{ cmd, timeoutMs, memMb, label: 'run' }], image, limits, onOutput: (s, t) => out.push([s, t]) });
  if (stdin !== undefined) h.write(stdin);
  if (onStart) await onStart(h);
  const r = await h.done;
  const text = (s) => out.filter(([st]) => st === s).map(([, t]) => t).join('');
  return { r, stdout: text('stdout'), stderr: text('stderr'), system: text('system'), handle: h };
}

const PY = (code) => ['python3', '-c', code];
// Uid the code runs as: 65534 when the server is root, else the server's own uid (see sandbox.js DOCKER_UID).
const codeUid = () => (process.getuid() === 0 ? 65534 : process.getuid());

// No daemon needed: the pull script and the language table must name the same images.
test('scripts/pull-images.sh pulls exactly the images languages.js runs', () => {
  const sh = readFileSync(new URL('../../../scripts/pull-images.sh', import.meta.url), 'utf8');
  const pulled = /^IMAGES="([^"]+)"/m.exec(sh)[1].split(' ').sort();
  assert.deepEqual(pulled, [...new Set(LANGUAGES.map((l) => l.image))].sort());
});

test('missingImages names the language images the daemon does not have', async () => {
  const sandbox = { imageStatus: async () => ({ daemonError: null, present: new Set(['python:3.12-slim', 'bash:5']) }) };
  assert.deepEqual(await missingImages(sandbox, ['python:3.12-slim', 'rust:1-slim', 'rust:1-slim', 'bash:5']), { daemonError: null, missing: ['rust:1-slim'] });
  const down = { imageStatus: async () => ({ daemonError: 'Cannot connect', present: new Set() }) };
  assert.deepEqual(await missingImages(down, ['bash:5']), { daemonError: 'Cannot connect', missing: ['bash:5'] });
});

describe('docker sandbox: runs', { skip: SKIP }, () => {
  test('hello world runs in python, and the workdir is removed afterwards', { skip: missing.includes('python:3.12-slim') && `image python:3.12-slim not pulled` }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const { r, stdout } = await run(sb, { files: { 'main.py': 'print("hello kiln")\n' }, cmd: ['python3', 'main.py'] });
    assert.equal(stdout, 'hello kiln\n');
    assert.equal(r.code, 0);
    assert.equal(r.signal, null);
    assert.equal(r.timedOut, false);
    assert.deepEqual(await readdir(path.join(dataDir, 'runs')), []);
  });

  test('the container has every isolation flag: no network, no swap, pids and nofile limits, dropped caps, non-root', { skip: missing.includes('python:3.12-slim') && 'python image not pulled' }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const seen = {};
    const script = "import time; time.sleep(4)";
    await run(sb, {
      cmd: PY(script), memMb: 256, limits: { pids: 32, fileMb: 10 }, timeoutMs: 15000,
      onStart: async () => {
        const deadline = Date.now() + 8000;
        while (!seen.name && Date.now() < deadline) {
          const names = leftovers(dataDir).filter((n) => n.startsWith('kiln-run-'));
          if (names.length) {
            seen.name = names[0];
            seen.host = JSON.parse(docker('inspect', seen.name, '--format', '{{json .HostConfig}}'));
            seen.cfg = JSON.parse(docker('inspect', seen.name, '--format', '{{json .Config}}'));
          } else await new Promise((res) => setTimeout(res, 50));
        }
      },
    });
    assert.ok(seen.name, 'the run container was never seen');
    const h = seen.host;
    assert.equal(h.NetworkMode, 'none');
    assert.equal(h.Memory, 256 * 1024 * 1024);
    assert.equal(h.MemorySwap, 256 * 1024 * 1024, 'memory-swap must equal memory');
    assert.equal(h.PidsLimit, 32);
    assert.equal(h.NanoCpus, 1e9);
    assert.equal(h.ReadonlyRootfs, true);
    assert.deepEqual(h.CapDrop, ['ALL']);
    assert.ok(h.SecurityOpt.includes('no-new-privileges'));
    assert.equal(seen.cfg.User, `${codeUid()}:${codeUid()}`);
    assert.match(h.Tmpfs['/tmp'], /noexec/);
    assert.ok(h.Ulimits.some((u) => u.Name === 'nofile' && u.Soft === 1024 && u.Hard === 1024), JSON.stringify(h.Ulimits));
    assert.ok(h.Ulimits.some((u) => u.Name === 'fsize' && u.Soft === 10 * 1024 * 1024));
    assert.ok(h.Binds.some((b) => b.endsWith(':/work')), 'only the workdir is bound');
    assert.equal(h.AutoRemove, true);
  });

  test('network access fails: no route out and no DNS', { skip: missing.includes('python:3.12-slim') && 'python image not pulled' }, async (t) => {
    const { sb } = await setup(t);
    const code = [
      'import os, socket',
      'print("ifaces", sorted(os.listdir("/sys/class/net")))',
      'try:',
      '  socket.create_connection(("1.1.1.1", 80), timeout=3); print("NET OPEN")',
      'except OSError as e: print("net blocked", type(e).__name__)',
      'try:',
      '  socket.getaddrinfo("example.com", 80); print("DNS OPEN")',
      'except OSError as e: print("dns blocked", type(e).__name__)',
    ].join('\n');
    const { r, stdout } = await run(sb, { cmd: PY(code), timeoutMs: 15000 });
    assert.equal(r.code, 0, stdout);
    assert.match(stdout, /ifaces \['lo'\]/);
    assert.match(stdout, /net blocked/);
    assert.match(stdout, /dns blocked/);
    assert.ok(!stdout.includes('OPEN'));
  });

  test('writes outside the workdir fail (read-only root); writes inside it work; /tmp is writable but not executable', { skip: missing.includes('python:3.12-slim') && 'python image not pulled' }, async (t) => {
    const { sb } = await setup(t);
    const code = [
      'import os, shutil, subprocess',
      'for p in ["/etc/kiln-evil", "/usr/kiln-evil", "/work/../kiln-evil"]:',
      '  try:',
      '    open(p, "w"); print("WROTE", p)',
      '  except OSError as e: print("denied", p, e.errno)',
      'open("/work/ok.txt", "w").write("ok"); print("workdir ok", open("/work/ok.txt").read())',
      'open("/tmp/t.txt", "w").write("t"); print("tmp ok")',
      'shutil.copy("/bin/true", "/tmp/true-copy"); os.chmod("/tmp/true-copy", 0o755)',
      'try:',
      '  print("exec rc", subprocess.call(["/tmp/true-copy"]))',
      'except OSError as e: print("tmp exec denied", e.errno)',
    ].join('\n');
    const { r, stdout } = await run(sb, { cmd: PY(code), timeoutMs: 15000 });
    assert.equal(r.code, 0, stdout);
    assert.doesNotMatch(stdout, /WROTE/);
    assert.match(stdout, /denied \/etc\/kiln-evil 30/); // EROFS
    assert.match(stdout, /denied \/usr\/kiln-evil 30/);
    assert.match(stdout, /workdir ok ok/);
    assert.match(stdout, /tmp ok/);
    assert.match(stdout, /tmp exec denied 13/); // EACCES: noexec
  });

  test('a fork bomb is contained by pids-limit', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 60000 }, async (t) => {
    const { sb } = await setup(t);
    const code = [
      'import os',
      'n = 0',
      'try:',
      '  while True:',
      '    os.fork(); n += 1',
      'except OSError:',
      '  pass',
      'print("forks", n, flush=True)',
    ].join('\n');
    const { r, stdout } = await run(sb, { cmd: PY(code), limits: { pids: 32 }, timeoutMs: 30000 });
    assert.equal(r.timedOut, false, 'the fork bomb must end on its own, not by the timeout');
    const counts = [...stdout.matchAll(/forks (\d+)/g)].map((m) => Number(m[1]));
    assert.ok(counts.length >= 1, stdout);
    assert.ok(Math.max(...counts) < 32, `forks ${counts} exceed the pids limit`);
  });

  test('memory limit: a program past --memory is OOM-killed and reported as 137', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 60000 }, async (t) => {
    const { sb } = await setup(t);
    const { r, system } = await run(sb, { cmd: PY('b = bytearray(600 * 1024 * 1024); print(len(b))'), memMb: 128, timeoutMs: 30000 });
    assert.equal(r.code, 137);
    assert.match(system, /out of memory/);
  });

  test('file size limit: writing past fileMb fails with EFBIG', { skip: missing.includes('python:3.12-slim') && 'python image not pulled' }, async (t) => {
    const { sb } = await setup(t);
    const code = 'import errno\ntry:\n  open("/work/big", "wb").write(b"x" * (3 * 1024 * 1024)); print("no limit")\nexcept OSError as e:\n  print("efbig", e.errno == errno.EFBIG)';
    const { r, stdout } = await run(sb, { cmd: PY(code), limits: { fileMb: 1 }, timeoutMs: 15000 });
    assert.equal(r.code, 0, stdout);
    assert.match(stdout, /efbig True/);
  });

  test('stdin reaches the program', { skip: missing.includes('python:3.12-slim') && 'python image not pulled' }, async (t) => {
    const { sb } = await setup(t);
    const { r, stdout } = await run(sb, { cmd: PY('import sys\nprint("got", sys.stdin.readline().strip())'), stdin: 'kiln\n', timeoutMs: 15000 });
    assert.equal(r.code, 0);
    assert.equal(stdout, 'got kiln\n');
  });

  test('the output cap stops a program that prints forever', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 60000 }, async (t) => {
    const { sb } = await setup(t);
    const started = Date.now();
    const { r, stdout } = await run(sb, { cmd: PY('while True: print("x" * 100)'), limits: { outputBytes: 10000 }, timeoutMs: 30000 });
    assert.equal(r.outputTruncated, true);
    assert.equal(stdout.length, 10000);
    assert.ok(Date.now() - started < 20000, 'the looping container must be stopped, not waited for');
  });

  test('a 5-second timeout kills the container and removes it', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 60000 }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const started = Date.now();
    const { r, system } = await run(sb, { cmd: PY('import time\nprint("sleeping", flush=True)\ntime.sleep(60)'), timeoutMs: 5000 });
    assert.equal(r.timedOut, true);
    assert.equal(r.code, null);
    assert.equal(r.signal, 'SIGKILL');
    assert.ok(Date.now() - started < 15000, `took ${Date.now() - started} ms`);
    assert.match(system, /timed out after 5000 ms/);
    assert.deepEqual(await waitGone(dataDir, 3000), []);
  });

  test('kill() stops a running container and removes it', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 60000 }, async (t) => {
    const { sb } = await setup(t);
    const { r } = await run(sb, {
      cmd: PY('import time\ntime.sleep(60)'), timeoutMs: 60000,
      onStart: (h) => new Promise((res) => setTimeout(() => { h.kill(); res(); }, 1500)),
    });
    assert.equal(r.killed, true);
    assert.equal(r.signal, 'SIGKILL');
  });

  test('a missing image fails fast with an error, never a pull', { timeout: 60000 }, async (t) => {
    const { sb } = await setup(t);
    const { r, stderr } = await run(sb, { cmd: ['true'], image: 'kiln-test-not-pulled:never', timeoutMs: 20000 });
    assert.notEqual(r.code, 0);
    assert.match(stderr, /Unable to find image|pull/i);
  });

  test('a shell inside the image runs a command with the same flags', { skip: missing.includes('bash:5') && 'image bash:5 not pulled' }, async (t) => {
    const { sb } = await setup(t);
    const { r, stdout } = await run(sb, { image: 'bash:5', cmd: ['bash', '-c', 'echo "hi from bash $(id -u)"; ulimit -n'], timeoutMs: 15000 });
    assert.equal(r.code, 0);
    assert.match(stdout, new RegExp(`hi from bash ${codeUid()}\n`));
    assert.match(stdout, /1024/);
  });

  test('node runs and sees the files of its workspace', { skip: missing.includes('node:22-slim') && 'node:22-slim not pulled' }, async (t) => {
    const { sb } = await setup(t);
    const { r, stdout } = await run(sb, { image: 'node:22-slim', files: { 'main.js': 'console.log(require("fs").readFileSync("main.js", "utf8").trim())\n' }, cmd: ['node', 'main.js'], timeoutMs: 15000 });
    assert.equal(r.code, 0);
    assert.equal(stdout, "console.log(require(\"fs\").readFileSync(\"main.js\", \"utf8\").trim())\n");
  });
});

// Every language whose image is pulled. Each program prints "hello kiln", then reads one stdin line and prints it back.
// The sandbox sends stdin to the step that is running, and compile steps ignore it: feedRun waits for the run step's
// container (the one whose command is the run argv) and writes the line there. The program blocks until then, so it cannot be missed.
async function feedRun(dataDir, cmd, write, finished) {
  const want = JSON.stringify(cmd);
  const label = `kiln.instance=${instanceOf(dataDir)}`;
  while (!finished()) {
    for (const id of docker('ps', '-q', '--filter', `label=${label}`).split('\n').filter(Boolean)) {
      // A container can exit between ps and inspect: that one is not the run step.
      const cmd = (() => { try { return execFileSync('docker', ['inspect', '--format', '{{json .Config.Cmd}}', id], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } })();
      if (cmd === want) return write('ping\n');
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('docker sandbox: every language', { skip: SKIP }, () => {
  const PROGRAMS = {
    python: ['main.py', 'print("hello kiln")\nprint("echo: " + input())\n'],
    javascript: ['main.js', 'console.log("hello kiln");\nprocess.stdin.once("data", (d) => { console.log("echo: " + d.toString().trim()); process.stdin.destroy(); });\n'],
    typescript: ['main.ts', 'const greeting: string = "hello kiln";\nconsole.log(greeting);\nprocess.stdin.once("data", (d: Buffer) => { console.log("echo: " + d.toString().trim()); process.stdin.destroy(); });\n'],
    rust: ['main.rs', 'use std::io;\nfn main() {\n    println!("hello kiln");\n    let mut line = String::new();\n    io::stdin().read_line(&mut line).unwrap();\n    println!("echo: {}", line.trim());\n}\n'],
    c: ['main.c', '#include <stdio.h>\nint main(void) {\n  char b[256] = "";\n  puts("hello kiln");\n  if (fgets(b, sizeof b, stdin)) printf("echo: %s", b);\n  return 0;\n}\n'],
    cpp: ['main.cpp', '#include <iostream>\n#include <string>\nint main() {\n  std::cout << "hello kiln" << std::endl;\n  std::string s;\n  std::getline(std::cin, s);\n  std::cout << "echo: " << s << std::endl;\n}\n'],
    go: ['main.go', 'package main\n\nimport (\n\t"bufio"\n\t"fmt"\n\t"os"\n)\n\nfunc main() {\n\tfmt.Println("hello kiln")\n\tline, _ := bufio.NewReader(os.Stdin).ReadString(\'\\n\')\n\tfmt.Print("echo: " + line)\n}\n'],
    java: ['Main.java', 'import java.io.*;\npublic class Main {\n  public static void main(String[] a) throws IOException {\n    System.out.println("hello kiln");\n    System.out.println("echo: " + new BufferedReader(new InputStreamReader(System.in)).readLine());\n  }\n}\n'],
    ruby: ['main.rb', 'puts "hello kiln"\nputs "echo: #{gets.chomp}"\n'],
    php: ['main.php', '<?php echo "hello kiln\\n"; echo "echo: " . trim(fgets(STDIN)) . "\\n";\n'],
    bash: ['main.sh', 'echo "hello kiln"\nread line\necho "echo: $line"\n'],
    csharp: ['main.cs', 'using System;\nConsole.WriteLine("hello kiln");\nConsole.WriteLine("echo: " + Console.ReadLine());\n'],
    fsharp: ['main.fsx', 'printfn "hello kiln"\nprintfn "echo: %s" (System.Console.ReadLine())\n'],
    kotlin: ['Main.kt', 'fun main() {\n    println("hello kiln")\n    println("echo: " + readLine())\n}\n'],
    swift: ['main.swift', 'print("hello kiln")\nprint("echo: \\(readLine() ?? "")")\n'],
    dart: ['main.dart', 'import "dart:io";\nvoid main() {\n  print("hello kiln");\n  print("echo: ${stdin.readLineSync()}");\n}\n'],
    lua: ['main.lua', 'print("hello kiln")\nprint("echo: " .. io.read("l"))\n'],
    perl: ['main.pl', 'print "hello kiln\\n";\nmy $l = <STDIN>;\nprint "echo: $l";\n'],
    r: ['main.r', 'cat("hello kiln\\n")\ncat(paste0("echo: ", readLines("stdin", n = 1), "\\n"))\n'],
    haskell: ['main.hs', 'main :: IO ()\nmain = do\n  putStrLn "hello kiln"\n  l <- getLine\n  putStrLn ("echo: " ++ l)\n'],
    elixir: ['main.exs', 'IO.puts("hello kiln")\nIO.puts("echo: " <> String.trim(IO.gets("")))\n'],
    erlang: ['main.erl', '-module(main).\n-export([main/1]).\nmain(_) ->\n    io:format("hello kiln~n"),\n    io:format("echo: ~s", [io:get_line("")]).\n'],
    julia: ['main.jl', 'println("hello kiln")\nprintln("echo: ", readline())\n'],
    zig: ['main.zig', 'const std = @import("std");\npub fn main() !void {\n    _ = std.os.linux.write(1, "hello kiln\\n", 11);\n    var buf: [256]u8 = undefined;\n    const n = try std.posix.read(std.posix.STDIN_FILENO, &buf);\n    _ = std.os.linux.write(1, "echo: ", 6);\n    _ = std.os.linux.write(1, &buf, n);\n}\n'],
    sql: ['main.sql', "SELECT 'hello kiln' AS greeting;\n"],
    clojure: ['main.clj', '(println "hello kiln")\n(println "echo:" (read-line))\n'],
    groovy: ['main.groovy', 'println "hello kiln"\nprintln "echo: " + System.in.newReader().readLine()\n'],
    ocaml: ['main.ml', 'let () = print_endline "hello kiln"\nlet () = print_endline ("echo: " ^ input_line stdin)\n'],
    nim: ['main.nim', 'echo "hello kiln"\necho "echo: ", stdin.readLine()\n'],
    crystal: ['main.cr', 'puts "hello kiln"\nputs "echo: #{gets}"\n'],
    fortran: ['main.f90', "program main\n  character(len=100) :: s\n  write(*,'(A)') 'hello kiln'\n  read(*,'(A)') s\n  write(*,'(A,A)') 'echo: ', trim(s)\nend program main\n"],
    powershell: ['main.ps1', 'Write-Output "hello kiln"\n$line = [Console]::In.ReadLine()\nWrite-Output "echo: $line"\n'],
    racket: ['main.rkt', '#lang racket\n(displayln "hello kiln")\n(displayln (string-append "echo: " (read-line)))\n'],
    prolog: ['main.prolog', ':- initialization(main, main).\nmain :- writeln("hello kiln"), read_line_to_string(user_input, L), format("echo: ~s~n", [L]).\n'],
  };
  for (const lang of LANGUAGES) {
    const [entry, source] = PROGRAMS[lang.id];
    const hasStdin = lang.id !== 'sql'; // SQL has no stdin: the script is the whole program
    test(`${lang.id}: hello world and a stdin line in ${lang.image}`, { skip: imagePresent(lang.image) ? false : `image ${lang.image} not pulled`, timeout: 300000 }, async (t) => {
      const { dataDir, sb } = await setup(t);
      const plan = planRun(lang.id, entry, [entry]);
      const out = [];
      let finished = false;
      const h = sb.run({ files: { [entry]: source }, steps: plan.steps, image: plan.image, env: plan.env, limits: { outputBytes: 1024 * 1024 }, onOutput: (s, x) => out.push([s, x]) });
      const feeding = hasStdin ? feedRun(dataDir, plan.steps.at(-1).cmd, (d) => h.write(d), () => finished) : null;
      const r = await h.done;
      finished = true;
      await feeding;
      const stdout = out.filter(([s]) => s === 'stdout').map(([, x]) => x).join('');
      assert.equal(r.code, 0, out.map(([s, x]) => `${s}: ${x}`).join(''));
      // Compile steps may print before the program does, so the program's lines are the end of stdout.
      assert.ok(stdout.trimEnd().endsWith(hasStdin ? 'hello kiln\necho: ping' : 'greeting\nhello kiln'), stdout);
    });
  }
});

describe('docker sandbox: terminals', { skip: SKIP }, () => {
  const skipPy = missing.includes('python:3.12-slim') && 'python image not pulled';

  test('a terminal is a real shell in its own container: files are present, resize reaches the pty, exit ends it', { skip: skipPy, timeout: 60000 }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const out = [];
    const h = await sb.open({
      files: { 'a.txt': 'kiln\n' }, image: 'python:3.12-slim', cmd: ['sh', '-i'], env: {}, cols: 80, rows: 24,
      limits: { outputBytes: 1024 * 1024 }, memMb: 512, idleMs: 60000, onOutput: (_s, x) => out.push(x),
    });
    const text = () => out.join('');
    const until = async (pred, ms = 15000) => { const end = Date.now() + ms; while (!pred() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return pred(); };
    assert.ok(await until(() => text().includes('kiln:/project$')), text());
    h.write('cat a.txt; stty size\n');
    assert.ok(await until(() => text().includes('24 80')), text());
    assert.ok(leftovers(dataDir).some((n) => n.startsWith('kiln-sh-')), 'the shell container is running');
    await h.resize(100, 30);
    h.write('stty size\n');
    assert.ok(await until(() => text().split('30 100').length > 1), text());
    h.write('exit\n');
    const r = await h.done;
    assert.equal(r.code, 0);
    assert.deepEqual(await waitGone(dataDir, 5000), []);
  });

  test('kill() ends the shell and removes its container', { skip: skipPy, timeout: 60000 }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const h = await sb.open({ files: {}, image: 'python:3.12-slim', cmd: ['sh', '-i'], env: {}, cols: 80, rows: 24, limits: {}, memMb: 512, idleMs: 0, onOutput: () => {} });
    await new Promise((r) => setTimeout(r, 1000));
    h.kill();
    const r = await h.done;
    assert.equal(r.killed, true);
    assert.deepEqual(await waitGone(dataDir, 5000), []);
    assert.deepEqual(await readdir(path.join(dataDir, 'runs')), []);
  });

  test('an idle shell is closed after idleMs and its container removed', { skip: skipPy, timeout: 60000 }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const lines = [];
    const h = await sb.open({ files: {}, image: 'python:3.12-slim', cmd: ['sh', '-i'], env: {}, cols: 80, rows: 24, limits: {}, memMb: 512, idleMs: 1500, onOutput: (_s, x) => lines.push(x) });
    const r = await h.done;
    assert.equal(r.idle, true);
    assert.match(lines.join(''), /no input for 2 s/);
    assert.deepEqual(await waitGone(dataDir, 5000), []);
  });

  test('the idle timeout is 15 minutes', () => {
    assert.equal(SHELL_IDLE_MS, 15 * 60 * 1000);
  });

  test('project files reach the open shell: changes and deletions are synced, and a shell symlink never leads to a host write', { skip: skipPy, timeout: 90000 }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const canary = path.join(dataDir, 'canary.txt');
    await writeFile(canary, 'SAFE');
    const out = [];
    const h = await sb.open({ files: { 'a.txt': 'one\n' }, image: 'python:3.12-slim', cmd: ['sh', '-i'], env: {}, cols: 80, rows: 24, limits: {}, memMb: 512, idleMs: 0, onOutput: (_s, x) => out.push(x) });
    const text = () => out.join('').replace(/\r/g, '');
    const until = async (pred, ms = 15000) => { const end = Date.now() + ms; while (!pred() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return pred(); };
    assert.ok(await until(() => text().includes('$')), text());
    await h.sync(new Map([['a.txt', 'two\n'], ['dir/b.txt', 'new\n']]));
    h.write('cat a.txt dir/b.txt; echo END\n');
    assert.ok(await until(() => text().includes('two\nnew\nEND')), text());
    // Synced files stay writable by the shell user (docker cp keeps the staged owner).
    h.write('echo more >> a.txt; cat a.txt; echo END1\n');
    assert.ok(await until(() => text().includes('more\nEND1')), text());
    await h.sync(new Map([['dir/b.txt', 'new\n']]));
    h.write('ls /work; echo END2\n');
    assert.ok(await until(() => text().includes('END2')), text());
    assert.doesNotMatch(text().split('END2')[0].split('ls /work')[1] ?? '', /a\.txt/);
    // A shell user replaces a project file with a symlink to a host path; the sync must not write through it.
    h.write(`ln -s ${canary} /work/evil.txt; mkdir -p /work/d; ln -s ${dataDir} /work/d/up; echo LINKED\n`);
    assert.ok(await until(() => text().includes('LINKED')), text());
    await h.sync(new Map([['evil.txt', 'PWNED'], ['d/up/canary.txt', 'PWNED']]));
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await readFile(canary, 'utf8'), 'SAFE');
    h.kill();
    await h.done;
  });

  test('the shell container has the same hardening as a run', { skip: skipPy, timeout: 60000 }, async (t) => {
    const { dataDir, sb } = await setup(t);
    const h = await sb.open({ files: {}, image: 'python:3.12-slim', cmd: ['sh', '-i'], env: {}, cols: 80, rows: 24, limits: { pids: 48 }, memMb: 512, idleMs: 0, onOutput: () => {} });
    const name = await until2(() => leftovers(dataDir).find((n) => n.startsWith('kiln-sh-')));
    const host = JSON.parse(docker('inspect', name, '--format', '{{json .HostConfig}}'));
    assert.equal(host.NetworkMode, 'none');
    assert.equal(host.Memory, 512 * 1024 * 1024);
    assert.equal(host.MemorySwap, host.Memory);
    assert.equal(host.PidsLimit, 48);
    assert.equal(host.ReadonlyRootfs, true);
    assert.deepEqual(host.CapDrop, ['ALL']);
    assert.ok(host.SecurityOpt.includes('no-new-privileges'));
    h.kill();
    await h.done;
  });
});

async function until2(fn, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for a container');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('docker sandbox: toolchains and startup', { skip: SKIP }, () => {
  test('availability follows the image store: present images are available, others name the pull script', () => {
    const present = new Set(['python:3.12-slim']);
    const list = toolchainsFromImages(present, null);
    assert.equal(list.find((l) => l.id === 'python').available, true);
    assert.equal(list.find((l) => l.id === 'rust').available, false);
    assert.match(list.find((l) => l.id === 'rust').version, /not pulled \(run scripts\/pull-images\.sh\)/);
  });

  test('a daemon that cannot be reached makes every language unavailable', () => {
    const list = toolchainsFromImages(new Set(['python:3.12-slim']), 'Cannot connect to the Docker daemon');
    assert.ok(list.every((l) => !l.available));
    assert.match(list[0].version, /docker daemon not reachable/);
  });

  test('GET /api/run/languages reports availability per image through the app', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 60000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-app-'));
    await chmod(dataDir, 0o755);
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    const owner = makeUser(app.ctx.db, 'Owner');
    const r = await app.api('GET', '/api/run/languages', undefined, owner.token);
    assert.equal(r.status, 200);
    const py = r.data.find((l) => l.id === 'python');
    assert.equal(py.available, true);
    assert.equal(py.version, 'python:3.12-slim');
  });

  test('the server stops and removes a run and a terminal on shutdown', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 120000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-stop-'));
    await chmod(dataDir, 0o755);
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    const owner = makeUser(app.ctx.db, 'Owner');
    const projectId = makeProject(app.ctx.db, owner.user.id);
    app.ctx.services.sync = { onDocUpdate: () => () => {}, getProjectFiles: async () => new Map([['slow.py', 'import time\nprint("ready", flush=True)\ntime.sleep(60)\n']]) };
    const c = wsClient(app.port, owner.token); await c.opened;
    const seen = [];
    c.ws.on('message', (d) => seen.push(JSON.parse(d.toString())));
    const started = await c.request({ t: 'run.start', projectId, entry: 'slow.py' });
    assert.equal(started.t, 'run.start.ok', JSON.stringify(started));
    const term = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    assert.equal(term.t, 'term.open.ok', JSON.stringify(term));
    await until2(() => seen.some((m) => m.t === 'run.output' && m.data.includes('ready')));
    await until2(() => leftovers(dataDir).length >= 2);
    await app.close();
    assert.deepEqual(await waitGone(dataDir, 10000), [], 'containers survived server shutdown');
  });

  test('closing the socket removes the run container and the terminal container', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 120000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-sock-'));
    await chmod(dataDir, 0o755);
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    const owner = makeUser(app.ctx.db, 'Owner');
    const projectId = makeProject(app.ctx.db, owner.user.id);
    app.ctx.services.sync = { onDocUpdate: () => () => {}, getProjectFiles: async () => new Map([['slow.py', 'import time\nprint("ready", flush=True)\ntime.sleep(60)\n']]) };
    const c = wsClient(app.port, owner.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'slow.py' });
    assert.equal(started.t, 'run.start.ok');
    const term = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    assert.equal(term.t, 'term.open.ok');
    await until2(() => leftovers(dataDir).length >= 2);
    c.close();
    assert.deepEqual(await waitGone(dataDir, 10000), [], 'containers survived the socket closing');
  });

  test('a terminal over the websocket: keys pass through to the shell, Ctrl+C and exit work', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 120000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-term-'));
    await chmod(dataDir, 0o755);
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    const owner = makeUser(app.ctx.db, 'Owner');
    const projectId = makeProject(app.ctx.db, owner.user.id);
    const files = new Map([['main.py', 'print(1)\n'], ['README.md', 'x']]);
    let onEdit = null;
    app.ctx.services.sync = { onDocUpdate: (_name, fn) => { onEdit = fn; return () => { onEdit = null; }; }, getProjectFiles: async () => new Map(files) };
    const c = wsClient(app.port, owner.token); await c.opened;
    const screens = new Map();
    c.ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.t === 'term.output') screens.set(m.termId, (screens.get(m.termId) ?? '') + m.data); });
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const text = () => screens.get(termId) ?? '';
    await until2(() => text().includes('kiln:/project$'));
    c.send({ t: 'term.input', termId, data: 'ls /work\r' });
    await until2(() => text().includes('main.py'));
    files.set('notes.txt', 'written after open\n');
    onEdit();
    // The sync lands about 300 ms after the edit plus one docker cp: type the command until the file shows up.
    const deadline = Date.now() + 15000;
    while (!text().includes('written after open') && Date.now() < deadline) {
      c.send({ t: 'term.input', termId, data: 'cat /work/notes.txt\r' });
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(text().includes('written after open'), text());
    c.send({ t: 'term.input', termId, data: 'sleep 30\r' });
    await new Promise((r) => setTimeout(r, 500));
    c.send({ t: 'term.input', termId, data: '\x03' });
    await until2(() => text().split('kiln:/project$').length > 3, 10000);
    c.send({ t: 'term.resize', termId, cols: 120, rows: 40 });
    c.send({ t: 'term.input', termId, data: 'stty size\r' });
    await until2(() => text().includes('40 120'));
    c.send({ t: 'term.input', termId, data: 'exit\r' });
    const ended = await c.next((m) => m.t === 'term.exit' && m.termId === termId, 15000);
    assert.equal(ended.code, 0);
    assert.deepEqual(await waitGone(dataDir, 10000), []);
    c.close();
  });

  test('a shared docker terminal: a viewer watches the shell, an Editor types only in type mode, the viewer never', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 120000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-share-'));
    await chmod(dataDir, 0o755);
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(async () => {
      await app.close();
      assert.deepEqual(await waitGone(dataDir), [], 'a kiln container was left behind');
      await rm(dataDir, { recursive: true, force: true });
    });
    const owner = makeUser(app.ctx.db, 'Owner');
    const projectId = makeProject(app.ctx.db, owner.user.id);
    const editor = makeUser(app.ctx.db, 'Edith');
    addMember(app.ctx.db, projectId, editor.user.id, 'Editor');
    const viewer = makeUser(app.ctx.db, 'Vic');
    addMember(app.ctx.db, projectId, viewer.user.id, 'Viewer');
    app.ctx.services.sync = { onDocUpdate: () => () => {}, getProjectFiles: async () => new Map([['main.py', 'print(1)\n']]) };
    // Each socket's terminal output, keyed by termId.
    const screenOf = (c) => {
      const screens = new Map();
      c.ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.t === 'term.output') screens.set(m.termId, (screens.get(m.termId) ?? '') + m.data); });
      return (id) => screens.get(id) ?? '';
    };
    const o = wsClient(app.port, owner.token); await o.opened;
    const ownerText = screenOf(o);
    const { termId } = await o.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    await until2(() => ownerText(termId).includes('kiln:/project$'));
    assert.equal((await o.request({ t: 'term.share', termId, mode: 'view' })).mode, 'view');

    const v = wsClient(app.port, viewer.token); await v.opened;
    const viewerText = screenOf(v);
    assert.equal((await v.request({ t: 'term.attach', termId })).t, 'term.attach.ok');
    o.send({ t: 'term.input', termId, data: 'echo watched-live\r' });
    await until2(() => viewerText(termId).includes('watched-live'));
    assert.equal((await v.request({ t: 'term.input', termId, data: 'echo zq\r' })).status, 403);

    const e = wsClient(app.port, editor.token); await e.opened;
    assert.equal((await e.request({ t: 'term.attach', termId })).t, 'term.attach.ok');
    assert.equal((await e.request({ t: 'term.input', termId, data: 'echo nope\r' })).status, 403); // view mode
    assert.equal((await o.request({ t: 'term.share', termId, mode: 'type' })).mode, 'type');
    assert.equal((await e.request({ t: 'term.input', termId, data: 'echo $((6*7))\r' })).t, 'term.input.ok');
    await until2(() => ownerText(termId).split('echo $((6*7))').slice(1).some((s) => s.includes('42')));
    assert.equal((await v.request({ t: 'term.input', termId, data: 'echo zq\r' })).status, 403); // still refused in type mode
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!ownerText(termId).includes('zq'), 'a viewer keystroke reached the shell');

    o.send({ t: 'term.input', termId, data: 'exit\r' });
    assert.equal((await e.next((m) => m.t === 'term.exit' && m.termId === termId, 15000)).code, 0);
    assert.equal((await v.next((m) => m.t === 'term.exit' && m.termId === termId, 15000)).code, 0);
    o.close(); v.close(); e.close();
  });

  test('a server that starts removes the containers an earlier server left behind for the same data dir', { skip: missing.includes('python:3.12-slim') && 'python image not pulled', timeout: 120000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-sweep-'));
    await chmod(dataDir, 0o755);
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    // What a killed server leaves behind: a created (or running) container with this data dir's label.
    const leftover = `kiln-run-leftover-${randomUUID()}`;
    docker('create', '--name', leftover, '--label', `kiln.instance=${instanceOf(dataDir)}`, '--label', 'kiln.sandbox=run', 'python:3.12-slim', 'sleep', '600');
    assert.ok(leftovers(dataDir).includes(leftover));
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(() => app.close());
    assert.deepEqual(await waitGone(dataDir, 20000), [], 'the startup sweep did not remove the leftover');
  });

  test('a daemon that cannot be reached is named in a startup warning, and the server still starts', { timeout: 60000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-dock-warn-'));
    await chmod(dataDir, 0o755);
    const logs = [];
    const before = process.env.DOCKER_HOST;
    process.env.DOCKER_HOST = 'unix:///kiln-test-no-such-socket.sock';
    t.after(async () => { if (before === undefined) delete process.env.DOCKER_HOST; else process.env.DOCKER_HOST = before; await rm(dataDir, { recursive: true, force: true }); });
    const app = await boot({ sandbox: 'docker', dataDir, log: (level, ...a) => logs.push(`${level} ${a.map(String).join(' ')}`) });
    t.after(() => app.close());
    await until2(() => logs.some((l) => l.includes('docker daemon not reachable')), 20000);
    const owner = makeUser(app.ctx.db, 'Owner');
    const r = await app.api('GET', '/api/run/languages', undefined, owner.token);
    assert.equal(r.status, 200);
    assert.ok(r.data.filter((l) => l.id !== 'reel').every((l) => l.available === false)); // Reel needs no image
  });
});

// Last check of the file: no run or terminal container is left on the daemon (any data dir). The compose service is
// also named kiln-..., so the match is on the names this sandbox gives its containers.
test('no kiln-run- or kiln-sh- containers are left on the daemon', { skip: SKIP }, () => {
  const names = docker('ps', '-a', '--filter', 'name=kiln-', '--format', '{{.Names}}').split('\n').filter(Boolean);
  assert.deepEqual(names.filter((n) => /^kiln-(run|sh)-/.test(n)), []);
});
