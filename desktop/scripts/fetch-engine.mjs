// Fetches the VSCodium extension server ("engine") that Kiln ships with the desktop app.
// Checks its SHA-256 before unpacking, and unpacks it to desktop/engine with the system tar.
// Does nothing when the right version is already unpacked. No dependencies.
//
// Usage: node scripts/fetch-engine.mjs [--from <local file or http(s) URL>] [--target <dir>]
//   --from    test hook: use a local tarball or another URL instead of the release
//   --target  test hook: unpack somewhere other than desktop/engine

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const VERSION = '1.121.03429';
const COMMIT = '824c4c46a288b839f13b24022655329c2aeb9f81';
const SHA256 = 'a51e6290115ac813ea547d406162db56737de575ebe64a6ebd37c08b6b98ae6b';
const RELEASE_URL = `https://github.com/VSCodium/vscodium/releases/download/${VERSION}/vscodium-reh-win32-x64-${VERSION}.tar.gz`;

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--from', '--target'].includes(key) || !value) throw new Error(`usage: fetch-engine.mjs [--from <file|url>] [--target <dir>] (bad argument: ${key})`);
    out[key.slice(2)] = value;
  }
  return out;
}

// True when the folder already holds this exact engine build.
async function isCurrent(dir) {
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const product = JSON.parse(await readFile(join(dir, 'product.json'), 'utf8'));
    return pkg.version === VERSION && product.commit === COMMIT && existsSync(join(dir, 'node.exe')) && existsSync(join(dir, 'out', 'server-main.js'));
  } catch {
    return false;
  }
}

async function fetchTo(source, file) {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status} for ${source}`);
    await pipeline(res.body, createWriteStream(file));
  } else {
    await copyFile(resolve(source), file);
  }
}

async function sha256Of(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function systemTar() {
  if (process.platform !== 'win32') return 'tar';
  // Git Bash puts its own GNU tar first on PATH, which cannot read C:\ paths. Windows ships bsdtar here.
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = resolve(args.target ?? join(here, '..', 'engine'));
  const source = args.from ?? RELEASE_URL;

  if (await isCurrent(target)) {
    console.log(`engine ${VERSION} is already in ${target}`);
    return;
  }

  const work = await mkdtemp(join(tmpdir(), 'kiln-engine-'));
  const tarball = join(work, 'engine.tar.gz');
  const stage = join(dirname(target), `.engine-stage-${process.pid}`);
  try {
    console.log(`fetching engine ${VERSION} from ${source}`);
    await fetchTo(source, tarball);

    const actual = await sha256Of(tarball);
    if (actual !== SHA256) {
      throw new Error(`checksum mismatch: expected ${SHA256}, got ${actual}. Nothing was unpacked.`);
    }

    await mkdir(stage, { recursive: true });
    const tar = spawnSync(systemTar(), ['-xzf', tarball, '-C', stage], { stdio: 'inherit' });
    if (tar.status !== 0) throw new Error(`tar failed with status ${tar.status ?? tar.error?.message}`);
    if (!(await isCurrent(stage))) throw new Error('the unpacked engine is not the expected version');

    await rm(target, { recursive: true, force: true });
    await rename(stage, target);
    console.log(`engine ${VERSION} unpacked to ${target}`);
  } finally {
    await rm(work, { recursive: true, force: true });
    await rm(stage, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`fetch-engine: ${err.message}`);
  process.exitCode = 1;
});
