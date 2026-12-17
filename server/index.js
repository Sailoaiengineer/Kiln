import { createApp } from './app.js';
const app = await createApp();
const port = await app.listen();
console.log(`Kiln server on http://localhost:${port}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await app.close(); process.exit(0); });
