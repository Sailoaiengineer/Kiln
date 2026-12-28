// End-to-end test of the desktop app: launches the real Electron main process with Playwright,
// signs up in local mode, creates a project, and checks the sandbox and window policy.
// Needs a display: run it as `xvfb-run -a node --test test/e2e.test.js` on Linux without DISPLAY.
// The web app must be built first (`npm run build:web`), because local mode serves ../dist.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktopDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;
const skip = noDisplay ? 'no DISPLAY: run with xvfb-run -a node --test test/e2e.test.js' : false;

const TIMEOUT = 180_000;
const created = [];
after(async () => {
  for (const dir of created) await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

// Writes a settings file so the app opens straight into local mode instead of the server picker.
async function presetLocalMode(userData) {
  await mkdir(userData, { recursive: true });
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ mode: 'local', servers: [], activeServer: null }));
}

async function launch() {
  const { _electron: electron } = require('playwright');
  const electronBinary = require('electron'); // the path to the Electron binary in node_modules
  if (!existsSync(join(desktopDir, '..', 'dist', 'index.html'))) {
    throw new Error('The web app is not built: run "npm run build:web" (or "npm run build" at the repo root) first.');
  }
  const root = await mkdtemp(join(tmpdir(), 'kiln-e2e-'));
  created.push(root);
  const userData = join(root, 'userData');
  await presetLocalMode(userData);
  const env = { ...process.env };
  delete env.KILN_DESKTOP_SMOKE; // smoke mode quits after the first page load
  // Chromium refuses its sandbox as root, which is the case in many containers. Tests only.
  const flags = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const app = await electron.launch({
    executablePath: electronBinary,
    args: [...flags, `--user-data-dir=${userData}`, desktopDir],
    env,
    timeout: TIMEOUT,
  });
  return { app, root };
}

test('desktop app signs up, creates a project and keeps the page sandboxed', { skip, timeout: TIMEOUT }, async () => {
  const { app } = await launch();
  try {
    const page = await app.firstWindow({ timeout: TIMEOUT });
    await page.waitForSelector('form[data-form="signin"]', { timeout: TIMEOUT });

    // Sign up with a fresh account.
    await page.click('button[data-act="sign-mode"]');
    await page.waitForSelector('form[data-form="signup"]');
    const email = `e2e-${Date.now()}@kiln.test`;
    await page.fill('form[data-form="signup"] input[name="name"]', 'E2E Tester');
    await page.fill('form[data-form="signup"] input[name="email"]', email);
    await page.fill('form[data-form="signup"] input[name="password"]', 'e2e-password-123');
    await page.click('form[data-form="signup"] button[type="submit"]');
    await page.waitForSelector('button[data-act="new-project"]', { timeout: TIMEOUT });

    // Create a project through the dialog.
    const projectName = `e2e-project-${Date.now()}`; // the server accepts letters, digits, dot, dash and underscore
    await page.click('button[data-act="new-project"]');
    await page.fill('#pd', projectName);
    await page.click('#pd-ok');
    await page.waitForFunction(() => location.hash === '#code', null, { timeout: TIMEOUT });

    const projects = await page.evaluate(async () => {
      const token = localStorage.getItem('kiln.token');
      const res = await fetch('/api/projects', { headers: { authorization: `Bearer ${token}` } });
      return res.json();
    });
    assert.ok(
      Array.isArray(projects) && projects.some((p) => p.name === projectName),
      `the new project "${projectName}" is listed by the server`,
    );

    // The preload bridge is present, and the page has no Node globals.
    const bridge = await page.evaluate(() => ({
      isDesktop: window.kilnDesktop?.isDesktop,
      requireType: typeof require,
      processType: typeof process,
    }));
    assert.equal(bridge.isDesktop, true, 'window.kilnDesktop.isDesktop is true');
    assert.equal(bridge.requireType, 'undefined', 'require is not defined in the page');
    assert.equal(bridge.processType, 'undefined', 'process is not defined in the page');

    // The update API reports a state. A development run is not packaged, so it never checks and stays idle.
    const update = await page.evaluate(() => new Promise((resolve) => {
      const off = window.kilnDesktop.update.onState((state) => {
        off();
        resolve(state);
      });
    }));
    assert.equal(update.status, 'idle', 'the update state is idle in a development run');

    // window.open to an outside site must not create an Electron window.
    const countWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    const before = await countWindows();
    await page.evaluate(() => window.open('https://example.com/', '_blank'));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(await countWindows(), before, 'window.open to https://example.com creates no BrowserWindow');
    assert.ok(page.url().startsWith('http://127.0.0.1:'), 'the app window stayed on the app origin');

    // A kiln:// link while the app is open reaches the page and opens the project (src/main.js registers onDeepLink).
    const projectId = projects.find((p) => p.name === projectName).id;
    await page.evaluate(() => { location.hash = 'hub'; });
    await page.waitForFunction(() => location.hash === '#hub', null, { timeout: TIMEOUT });
    await app.evaluate(({ BrowserWindow }, route) => BrowserWindow.getAllWindows()[0].webContents.send('kiln:deeplink', route), `#open=${projectId}`);
    await page.waitForFunction(() => location.hash === '#code', null, { timeout: TIMEOUT });
  } finally {
    await app.close();
  }
});
