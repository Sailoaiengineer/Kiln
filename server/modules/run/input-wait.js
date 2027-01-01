// Tells when a program is blocked reading its standard input, from Linux's own /proc (the system call each thread is in).
// shortcut: Linux and the process driver only, and not programs that poll for input (Node). The page falls back to its own guess there.
import { readdirSync, readFileSync } from 'node:fs';

const READ = { x64: '0', arm64: '63' }[process.arch];
const POLL_MS = 100;
const MAX_TASKS = 64;

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const list = (p) => { try { return readdirSync(p); } catch { return []; } };

export function readsStdin(pid) {
  if (process.platform !== 'linux' || !READ) return false;
  let left = MAX_TASKS;
  const pids = [pid];
  for (const p of pids) {
    for (const t of list(`/proc/${p}/task`)) {
      if (left-- <= 0) return false;
      if (read(`/proc/${p}/task/${t}/syscall`).startsWith(`${READ} 0x0 `)) return true;
      pids.push(...read(`/proc/${p}/task/${t}/children`).split(' ').filter(Boolean));
    }
  }
  return false;
}

// Calls onWait once each time the program starts to wait. fed(): input was sent, so the next wait is a new one.
export function watchInput(pid, onWait) {
  let told = false;
  const timer = setInterval(() => { if (!told && readsStdin(pid)) { told = true; onWait(); } }, POLL_MS);
  timer.unref();
  return { fed: () => { told = false; }, stop: () => clearInterval(timer) };
}
