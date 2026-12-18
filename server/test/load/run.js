// Load test for the 50-member target. Boots the server in-process, creates one project with N members and connects
// N real clients (/ws, project and scene Yjs docs, awareness) over WebSockets, then runs the scenarios.
// Usage: npm run test:load -- [--users N] [--seconds S] [--scenario join|typing|chat|scene|awareness|all]
// Exit code 1 when an assertion fails or a latency scenario's p95 exceeds the 150 ms budget.
import { parseArgs } from 'node:util';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import * as Y from 'yjs';
import { boot, makeUser, makeProject, addMember } from '../helpers.js';
import { CHANNEL_NAME, FILE, closeAll, connectAll, meter } from './clients.js';
import { BUDGET_P95_MS, DEFAULT_SECONDS, SCENARIOS, sceneObjectIds } from './scenarios.js';
import { summarize } from './stats.js';

const ORDER = ['typing', 'chat', 'scene', 'awareness'];
const usage = (msg) => { console.error(`${msg}\nusage: npm run test:load -- [--users N] [--seconds S] [--scenario join|typing|chat|scene|awareness|all]`); process.exit(2); };
const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : null);

// Roles for N members: 1 Owner, about 8% Admins (4 of 50), about 10% Viewers (5 of 50), the rest Editors (40 of 50).
function rolesFor(users) {
  const admins = Math.round(users * 0.08);
  const viewers = Math.round(users * 0.1);
  return ['Owner', ...Array(admins).fill('Admin'), ...Array(users - 1 - admins - viewers).fill('Editor'), ...Array(viewers).fill('Viewer')];
}

async function setup(users, log) {
  const s = await boot({ log: (level, ...a) => { if (level === 'error') console.error('[server]', ...a); } });
  const db = s.ctx.db;
  const roles = rolesFor(users);
  const owner = makeUser(db, 'Load 0');
  const projectId = makeProject(db, owner.user.id);
  const pool = [{ ...owner, role: 'Owner' }];
  for (let i = 1; i < users; i++) {
    const u = makeUser(db, `Load ${i}`);
    addMember(db, projectId, u.user.id, roles[i]);
    pool.push({ ...u, role: roles[i] });
  }
  const editors = pool.filter((p) => p.role === 'Editor').length;
  const channel = await s.api('POST', `/api/chat/projects/${projectId}/channels`, { name: CHANNEL_NAME }, owner.token);
  if (channel.status !== 200) throw new Error(`channel create failed: ${channel.status} ${JSON.stringify(channel.data)}`);
  await s.ctx.services.sync.writeFile(projectId, FILE, '');
  const sceneDoc = await s.ctx.services.sync.getDoc(`scene:${projectId}`);
  const ids = sceneObjectIds(Math.min(10, editors));
  sceneDoc.transact(() => {
    const objects = sceneDoc.getMap('objects');
    ids.forEach((id, k) => objects.set(id, new Y.Map(Object.entries({
      type: 'cube', name: `Load ${k}`, position: [k, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#CBD5E1',
      preset: 'Standard', roughness: 0.5, metalness: 0.1, opacity: 1, transmission: 0, order: k,
    }))));
  }, 'load-setup');
  log(`server on ${s.base}: ${users} members (${pool.filter((p) => p.role === 'Owner').length} Owner, ${pool.filter((p) => p.role === 'Admin').length} Admin, ${editors} Editor, ${pool.filter((p) => p.role === 'Viewer').length} Viewer)`);
  return { s, base: s.base, port: s.port, projectId, channelId: channel.data.id, pool };
}

// Runs fn while sampling RSS, event-loop delay, CPU and bytes. A scenario that throws is recorded as a failure.
async function measure(name, fn) {
  let rssMax = process.memoryUsage().rss;
  const rssStart = rssMax;
  const sampler = setInterval(() => { rssMax = Math.max(rssMax, process.memoryUsage().rss); }, 200);
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const bytes0 = meter.bytes; const frames0 = meter.frames;
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  let r;
  try {
    r = await fn();
  } catch (e) {
    r = { name, sent: 0, delivered: 0, expected: 0, latency: summarize([]), sendMs: 0, failures: [`threw: ${e.message}`] };
  }
  const wallMs = performance.now() - t0;
  loop.disable();
  clearInterval(sampler);
  rssMax = Math.max(rssMax, process.memoryUsage().rss);
  const cpu = process.cpuUsage(cpu0);
  const sec = wallMs / 1000;
  const failures = [...r.failures];
  if (name !== 'join') {
    if (r.latency.n === 0) failures.push('no deliveries were measured');
    else if (r.latency.p95 > BUDGET_P95_MS) failures.push(`p95 ${round(r.latency.p95)} ms exceeds the ${BUDGET_P95_MS} ms budget`);
  }
  return {
    ...r,
    failures,
    pass: failures.length === 0,
    wallMs: round(wallMs),
    bytes: meter.bytes - bytes0,
    bytesPerSec: round((meter.bytes - bytes0) / sec),
    frames: meter.frames - frames0,
    framesPerSec: round((meter.frames - frames0) / sec),
    deliveredPerSec: round(r.delivered / sec),
    rssStartMB: round(rssStart / 2 ** 20),
    rssMaxMB: round(rssMax / 2 ** 20),
    loopP50Ms: round(loop.percentile(50) / 1e6),
    loopP99Ms: round(loop.percentile(99) / 1e6),
    loopMaxMs: round(loop.max / 1e6),
    cpuPct: round(((cpu.user + cpu.system) / 1000 / wallMs) * 100),
  };
}

function printTable(rows) {
  const head = ['scenario', 'sent', 'delivered/expected', 'p50 ms', 'p95 ms', 'p99 ms', 'max ms', 'deliv/s', 'frames/s', 'MB to clients', 'RSS max MB', 'loop p99 ms', 'loop max ms', 'CPU %', 'result'];
  const f = (v) => (v === null || v === undefined ? '-' : String(v));
  const lines = rows.map((r) => [
    r.name, f(r.sent), r.expected === null ? `${r.delivered}/-` : `${r.delivered}/${r.expected}`, f(r.latency.p50 && round(r.latency.p50)), f(r.latency.p95 && round(r.latency.p95)),
    f(r.latency.p99 && round(r.latency.p99)), f(r.latency.max && round(r.latency.max)), f(r.deliveredPerSec), f(r.framesPerSec),
    f(round(r.bytes / 2 ** 20)), f(r.rssMaxMB), f(r.loopP99Ms), f(r.loopMaxMs), f(r.cpuPct), r.pass ? 'PASS' : 'FAIL',
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i].length)));
  const row = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(row(head));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const l of lines) console.log(row(l));
}

async function main() {
  const { values } = parseArgs({
    options: {
      users: { type: 'string', default: '50' },
      seconds: { type: 'string' },
      scenario: { type: 'string', default: 'all' },
    },
    strict: true,
  });
  const users = Number(values.users);
  if (!Number.isInteger(users) || users < 2) usage('--users must be an integer of at least 2');
  const seconds = values.seconds === undefined ? null : Number(values.seconds);
  if (seconds !== null && !(seconds > 0)) usage('--seconds must be a positive number');
  if (values.scenario !== 'all' && values.scenario !== 'join' && !ORDER.includes(values.scenario)) usage(`unknown --scenario ${values.scenario}`);
  const selected = values.scenario === 'all' ? ORDER : ORDER.filter((n) => n === values.scenario);

  const log = (...a) => console.log(...a);
  const env = await setup(users, log);
  const ctx = { s: env.s, base: env.base, port: env.port, projectId: env.projectId, channelId: env.channelId, clients: [] };
  const rows = [];
  try {
    // The join storm always runs first: it builds the 50 connected clients every timed scenario uses.
    const joinRow = await measure('join', async () => {
      const { clients, syncMs } = await connectAll(env.port, env.projectId, env.channelId, env.pool);
      ctx.clients = clients;
      const stats = summarize(syncMs);
      return {
        name: 'join', sent: clients.length, delivered: clients.length, expected: clients.length, latency: stats, sendMs: 0,
        failures: [], detail: { syncedClients: clients.length, allSyncedMs: round(stats.max) },
      };
    });
    rows.push(joinRow);
    if (joinRow.pass) {
      for (const name of selected) {
        const secs = seconds ?? DEFAULT_SECONDS[name];
        log(`running ${name} for ${secs} s`);
        rows.push(await measure(name, () => SCENARIOS[name](ctx, secs)));
      }
    }
  } finally {
    closeAll(ctx.clients);
    await env.s.close();
    rmSync(env.s.ctx.config.dataDir, { recursive: true, force: true });
  }

  console.log('');
  printTable(rows);
  const joinResult = rows[0];
  console.log(`\njoin storm: ${joinResult.sent} clients synced; time to ready p50 ${round(joinResult.latency.p50)} ms, p95 ${round(joinResult.latency.p95)} ms, max ${round(joinResult.latency.max)} ms`);
  console.log(`budget: p95 fan-out <= ${BUDGET_P95_MS} ms (latency scenarios)`);
  const pass = rows.every((r) => r.pass);
  for (const r of rows) for (const msg of r.failures) console.log(`FAIL ${r.name}: ${msg}`);

  const report = {
    startedAt: new Date().toISOString(),
    machine: { cpus: cpus().length, cpuModel: cpus()[0]?.model, totalMemMB: round(totalmem() / 2 ** 20), kernel: release(), node: process.version },
    args: { users, seconds, scenarios: ['join', ...selected] },
    budgetP95Ms: BUDGET_P95_MS,
    pass,
    scenarios: rows,
  };
  const file = join(tmpdir(), `kiln-load-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nresult JSON: ${file}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
