// Server process for the scale test (scale.js). Boots the real app on a file database and reports its own
// event-loop delay, CPU, memory and socket count to the parent once a second, so the numbers are the server's alone.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createApp } from '../../app.js';

const { dbPath, dataDir } = JSON.parse(process.argv[2]);
const app = await createApp({ dbPath, dataDir, trustProxy: true, log: (level, ...a) => { if (level === 'error') console.error('[server]', ...a); } });
const port = await app.listen(0, '127.0.0.1');

const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let cpu = process.cpuUsage();
let at = performance.now();
const timer = setInterval(() => {
  const now = performance.now(); const used = process.cpuUsage(cpu);
  process.send({
    t: 'metrics', rssMb: process.memoryUsage().rss / 2 ** 20, cpuPct: ((used.user + used.system) / 1000 / (now - at)) * 100,
    loopP99: loop.percentile(99) / 1e6, loopMax: loop.max / 1e6, hubClients: app.ctx.hub.clients.size,
  });
  cpu = process.cpuUsage(); at = now; loop.reset();
}, 1000);

process.on('message', async (m) => {
  if (m.t !== 'stop') return;
  clearInterval(timer);
  await app.close();
  process.exit(0);
});
process.send({ t: 'ready', port });
