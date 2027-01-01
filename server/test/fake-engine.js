// Test helper: a stand-in for the extension engine. Same layout as the real one (node, product.json, out/server-main.js).
// It records how it was started (args, pid, any Kiln/Electron/VS Code variables it inherited) and prints the line startEngine waits for.
import { copyFile, link, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SERVER_MAIN = `
const { appendFileSync } = require('node:fs');
const env = process.env;
appendFileSync(env.FAKE_ENGINE_RECORD, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), leaked: Object.keys(env).filter((k) => /^(KILN_|ELECTRON_|VSCODE_)/.test(k)) }) + '\\n');
if (env.FAKE_ENGINE_MODE === 'exit') { console.error("Error: Cannot find module 'fake-missing'"); process.exit(3); }
console.log('Extension host agent listening on 127.0.0.1');
setInterval(() => {}, 1000);
`;

export async function fakeEngine(root) {
  const engineDir = join(root, 'engine');
  await mkdir(join(engineDir, 'out'), { recursive: true });
  const bin = join(engineDir, process.platform === 'win32' ? 'node.exe' : 'node');
  await link(process.execPath, bin).catch(() => copyFile(process.execPath, bin));
  await writeFile(join(engineDir, 'product.json'), JSON.stringify({ commit: 'c0ffee', quality: 'stable' }));
  await writeFile(join(engineDir, 'out', 'server-main.js'), SERVER_MAIN);
  return engineDir;
}

// Sets env vars for one test; the returned function puts them back.
export function setEnv(vars) {
  const old = {};
  for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; process.env[k] = v; }
  return () => { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

export async function starts(file) {
  return (await readFile(file, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
