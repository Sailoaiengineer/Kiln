// Scale test: many people online at once across many projects, with the server in its own process.
// Unlike run.js (50 members on one project, all in one process), this measures the server alone while separate
// client processes play the users. Not part of npm test.
//
// Usage: npm run test:scale -- [--users 5000] [--per-project 10] [--seconds 60] [--ramp 60] [--workers 3]
//                              [--typers 0.2] [--active 1] [--logins-per-sec 0]
// Each online user: one /ws socket subscribed to its project channel and its project's Yjs document with awareness.
// Steady phase per user: cursor move 1/s, GET /api/auth/me every 30 s, a chat post every 2 min; a --typers share of
// users also types 2 keystrokes/s. --active below 1 leaves that share of users idle: connected, HTTP only. --logins-per-sec adds password logins (scrypt) during the steady phase.
// Exit code 1 when a budget is missed: typing and chat p95 <= 150 ms, HTTP p95 <= 250 ms, logins p95 <= 1000 ms,
// at least 99% of expected deliveries seen, and no failed connections.
import { fork } from 'node:child_process';
import { parseArgs } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../app.js';
import { createSession, newId } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { FILE, HIST_MS, newHist } from './scale-worker.js';

const { values: a } = parseArgs({ options: {
  users: { type: 'string', default: '5000' }, 'per-project': { type: 'string', default: '10' },
  seconds: { type: 'string', default: '60' }, ramp: { type: 'string', default: '60' }, workers: { type: 'string', default: '3' },
  typers: { type: 'string', default: '0.2' }, active: { type: 'string', default: '1' }, 'logins-per-sec': { type: 'string', default: '0' },
} });
const USERS = +a.users; const PER = +a['per-project']; const SECONDS = +a.seconds; const RAMP_MS = +a.ramp * 1000;
const WORKERS = +a.workers; const TYPERS = +a.typers; const ACTIVE = +a.active; const LOGIN_RATE = +a['logins-per-sec'];
const PASSWORD = 'scale-test-password';
const here = import.meta.dirname;
const log = (...m) => console.log(`[scale ${new Date().toISOString().slice(11, 19)}]`, ...m);

export function pct(h, p) {
  const n = h.reduce((s, c) => s + c, 0);
  if (!n) return null;
  let seen = 0;
  for (let ms = 0; ms < h.length; ms++) { seen += h[ms]; if (seen >= n * p) return ms; }
  return HIST_MS;
}
const add = (x, y) => x.map((v, i) => v + y[i]);

// active: moves a cursor and chats; typer: an active user who also types. Idle users stay connected and still make HTTP calls.
const activity = () => { const active = Math.random() < ACTIVE; return { active, typer: active && Math.random() < TYPERS / ACTIVE }; };

// Seeding goes straight to the database file, then the app is closed so the server process starts on it fresh.
async function seed(dbPath, dataDir) {
  const app = await createApp({ dbPath, dataDir, log: () => {} });
  const { db } = app.ctx;
  const passwordHash = await app.ctx.services.auth.hashPassword(PASSWORD);
  const users = []; const projects = []; const logins = [];
  const now = Date.now();
  tx(db, () => {
    const insUser = db.prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?)');
    const insProject = db.prepare('INSERT INTO projects (id, name, owner_id, created_at) VALUES (?,?,?,?)');
    const insMember = db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)');
    const insChannel = db.prepare('INSERT INTO channels (id, project_id, kind, name, topic, is_private, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)');
    const insChanMember = db.prepare('INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)');
    let project = null;
    for (let n = 0; n < USERS; n++) {
      const id = newId('u_');
      insUser.run(id, `${id}@scale.test`, `Scale ${n}`, passwordHash, now);
      if (n % PER === 0) {
        project = { id: newId('p_'), channelId: newId('c_'), size: Math.min(PER, USERS - n) };
        insProject.run(project.id, `scale-${n / PER}`, id, now);
        insChannel.run(project.channelId, project.id, 'channel', 'general', '', 0, id, now);
        projects.push(project);
      }
      insMember.run(project.id, id, n % PER === 0 ? 'Owner' : 'Editor', now);
      insChanMember.run(project.channelId, id, now);
      users.push({ n, userId: id, token: createSession(db, id), projectId: project.id, channelId: project.channelId, peers: project.size - 1, ...activity() });
    }
    const loginCount = Math.ceil(LOGIN_RATE * SECONDS);
    for (let i = 0; i < loginCount; i++) {
      const id = newId('u_');
      insUser.run(id, `${id}@login.scale.test`, `Login ${i}`, passwordHash, now);
      logins.push(`${id}@login.scale.test`);
    }
  });
  for (const p of projects) await app.ctx.services.sync.writeFile(p.id, FILE, '');
  await app.close();
  return { users, logins, projects: projects.length };
}

function loginStorm(port, emails, startAt) {
  const h = newHist(); let failed = 0;
  const jobs = emails.map(async (email, i) => {
    await new Promise((r) => setTimeout(r, startAt + (i * 1000) / LOGIN_RATE - (performance.timeOrigin + performance.now())));
    const t0 = performance.now();
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `172.16.${(i >> 8) & 255}.${i & 255}` }, body: JSON.stringify({ email, password: PASSWORD }) });
      await r.arrayBuffer();
      if (!r.ok) failed++;
    } catch { failed++; }
    h[Math.min(HIST_MS, Math.round(performance.now() - t0))]++;
  });
  return Promise.all(jobs).then(() => ({ h, failed, sent: emails.length }));
}

const dir = mkdtempSync(join(tmpdir(), 'kiln-scale-'));
chmodSync(dir, 0o755);
const dbPath = join(dir, 'kiln.db');
log(`seeding ${USERS} users in projects of ${PER}${LOGIN_RATE ? ` and ${Math.ceil(LOGIN_RATE * SECONDS)} login accounts` : ''}`);
const seeded = await seed(dbPath, dir);

const server = fork(join(here, 'scale-server.js'), [JSON.stringify({ dbPath, dataDir: dir })], { execArgv: ['--no-warnings=ExperimentalWarning', ...(process.env.KILN_SCALE_PROF ? ['--cpu-prof', `--cpu-prof-dir=${process.env.KILN_SCALE_PROF}`] : [])] }); // KILN_SCALE_PROF=dir writes a CPU profile of the server
const metrics = [];
const port = await new Promise((r) => server.on('message', (m) => { if (m.t === 'ready') r(m.port); else if (m.t === 'metrics') metrics.push({ at: Date.now(), ...m }); }));
log(`server on port ${port}; ${seeded.projects} projects; ${WORKERS} client processes; ramp ${RAMP_MS / 1000} s, steady ${SECONDS} s`);

const startAt = performance.timeOrigin + performance.now() + RAMP_MS + 15_000; // ramp, then 15 s for the slowest to finish joining
const shares = Array.from({ length: WORKERS }, (_, w) => seeded.users.filter((u) => u.n % WORKERS === w));
const results = await Promise.all([
  ...shares.map((users) => new Promise((resolve, reject) => {
    const w = fork(join(here, 'scale-worker.js'), [], { execArgv: ['--no-warnings=ExperimentalWarning', '--max-old-space-size=4096'] });
    w.on('message', (m) => { if (m.t === 'done') resolve(m); });
    w.on('exit', (code) => { if (code) reject(new Error(`client process exited with ${code}`)); });
    w.send({ port, users, rampMs: RAMP_MS, startAt, seconds: SECONDS });
  })),
  LOGIN_RATE ? loginStorm(port, seeded.logins, startAt) : null,
]);
const storm = LOGIN_RATE ? results.pop() : (results.pop(), null);

server.send({ t: 'stop' });
await new Promise((r) => server.on('exit', r));
rmSync(dir, { recursive: true, force: true });

const sum = (f) => results.reduce((s, r) => s + f(r), 0);
const hist = Object.fromEntries(['ready', 'typing', 'chat', 'http'].map((k) => [k, results.map((r) => r.hist[k]).reduce(add)]));
const steady = metrics.filter((m) => m.at >= startAt && m.at <= startAt + SECONDS * 1000);
const ramp = metrics.filter((m) => m.at < startAt);
const peak = (rows, k) => Math.max(0, ...rows.map((m) => m[k]));
const avg = (rows, k) => rows.reduce((s, m) => s + m[k], 0) / (rows.length || 1);
const row = (name, h, extra = '') => `${name.padEnd(8)} n=${String(h.reduce((s, c) => s + c, 0)).padEnd(8)} p50=${pct(h, 0.5)} p95=${pct(h, 0.95)} p99=${pct(h, 0.99)} ms ${extra}`;
const counts = Object.fromEntries(Object.keys(results[0].counts).map((k) => [k, sum((r) => r.counts[k])]));
const typingSeen = counts.typingDue ? counts.typingSeen / counts.typingDue : 1;
const chatSeen = counts.chatDue ? counts.chatSeen / counts.chatDue : 1;
const errors = { connect: sum((r) => r.errors.connect), closed: sum((r) => r.errors.closed), http: sum((r) => r.errors.http) };

console.log(`\n${USERS} users online (${sum((r) => r.live)} connected), ${seeded.projects} projects of ${PER}, ${SECONDS} s steady, ${cpus().length} vCPUs`);
console.log(row('join', hist.ready, '(time until /ws and the project document are both ready)'));
console.log(row('typing', hist.typing, `seen ${(typingSeen * 100).toFixed(2)}% of ${counts.typingDue} expected (${counts.typed} keystrokes)`));
console.log(row('chat', hist.chat, `seen ${(chatSeen * 100).toFixed(2)}% of ${counts.chatDue} expected (${counts.chats} posts)`));
console.log(row('http', hist.http, `(${counts.httpCalls} calls)`));
if (storm) console.log(row('login', storm.h, `(${storm.sent} logins at ${LOGIN_RATE}/s, ${storm.failed} failed)`));
console.log(`server   steady: CPU avg ${avg(steady, 'cpuPct').toFixed(0)}% peak ${peak(steady, 'cpuPct').toFixed(0)}% (one core = 100), loop p99 max ${peak(steady, 'loopP99').toFixed(0)} ms, loop max ${peak(steady, 'loopMax').toFixed(0)} ms, RSS max ${peak(metrics, 'rssMb').toFixed(0)} MB`);
console.log(`server   ramp:   CPU peak ${peak(ramp, 'cpuPct').toFixed(0)}%, loop max ${peak(ramp, 'loopMax').toFixed(0)} ms, sockets ${peak(metrics, 'hubClients')} on /ws`);
console.log(`clients  loop p99 steady ${Math.max(...results.map((r) => r.loopSteady.p99)).toFixed(0)} ms (if high, the client processes, not the server, limit the numbers)`);
console.log(`errors   failed connections ${errors.connect}, sockets closed early ${errors.closed}, HTTP errors ${errors.http}`);

const failures = [];
const budget = (name, h, ms) => { const v = pct(h, 0.95); if (v === null || v > ms) failures.push(`${name} p95 ${v} ms over ${ms} ms`); };
budget('typing', hist.typing, 150); budget('chat', hist.chat, 150); budget('http', hist.http, 250);
if (storm) { budget('login', storm.h, 1000); if (storm.failed) failures.push(`${storm.failed} logins failed`); }
if (typingSeen < 0.99) failures.push(`typing deliveries ${(typingSeen * 100).toFixed(2)}% under 99%`);
if (chatSeen < 0.99) failures.push(`chat deliveries ${(chatSeen * 100).toFixed(2)}% under 99%`);
if (errors.connect) failures.push(`${errors.connect} users could not connect`);
const out = join(tmpdir(), `kiln-scale-${USERS}-${Date.now()}.json`);
writeFileSync(out, JSON.stringify({ args: a, counts, errors, typingSeen, chatSeen, storm: storm && { failed: storm.failed, p50: pct(storm.h, 0.5), p95: pct(storm.h, 0.95) }, p: Object.fromEntries(Object.entries(hist).map(([k, h]) => [k, { p50: pct(h, 0.5), p95: pct(h, 0.95), p99: pct(h, 0.99) }])), metrics }, null, 1));
console.log(failures.length ? `FAIL\n  ${failures.join('\n  ')}` : 'PASS', `\nresult: ${out}`);
process.exit(failures.length ? 1 : 0);
