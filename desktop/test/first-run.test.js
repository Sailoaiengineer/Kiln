// End-to-end test of a first run in the desktop app: a new tab, code typed in, F5, and the output shows
// with no dialog in between. An unknown text opens the language list; choosing a language runs it;
// an HTML tab asks for a file name. Same setup as e2e.test.js (Electron through Playwright, local mode).
// Needs a display: run it as `xvfb-run -a node --test test/first-run.test.js` on Linux without DISPLAY.
// The web app must be built first (`npm run build:web`), because local mode serves ../dist.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktopDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;
const skip = noDisplay ? 'no DISPLAY: run with xvfb-run -a node --test test/first-run.test.js' : false;

const TIMEOUT = 180_000;
const created = [];
after(async () => {
  for (const dir of created) await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

async function presetLocalMode(userData) {
  await mkdir(userData, { recursive: true });
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ mode: 'local', servers: [], activeServer: null }));
}

async function launch() {
  const { _electron: electron } = require('playwright');
  const electronBinary = require('electron');
  if (!existsSync(join(desktopDir, '..', 'dist', 'index.html'))) {
    throw new Error('The web app is not built: run "npm run build:web" (or "npm run build" at the repo root) first.');
  }
  const root = await mkdtemp(join(tmpdir(), 'kiln-first-run-'));
  created.push(root);
  const userData = join(root, 'userData');
  await presetLocalMode(userData);
  const env = { ...process.env };
  delete env.KILN_DESKTOP_SMOKE;
  const flags = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const app = await electron.launch({
    executablePath: electronBinary,
    args: [...flags, `--user-data-dir=${userData}`, desktopDir],
    env,
    timeout: TIMEOUT,
  });
  return { app, root, userData };
}

test('a new tab runs without a dialog, an unknown text asks for its language, and HTML asks to save', { skip, timeout: TIMEOUT }, async () => {
  const { app, userData } = await launch();
  try {
    const page = await app.firstWindow({ timeout: TIMEOUT });
    await page.waitForSelector('form[data-form="signin"]', { timeout: TIMEOUT });

    // Sign up with a fresh local account and make a project.
    await page.click('button[data-act="sign-mode"]');
    await page.waitForSelector('form[data-form="signup"]');
    await page.fill('form[data-form="signup"] input[name="name"]', 'First Run');
    await page.fill('form[data-form="signup"] input[name="email"]', `first-run-${Date.now()}@kiln.test`);
    await page.fill('form[data-form="signup"] input[name="password"]', 'first-run-password-123');
    await page.click('form[data-form="signup"] button[type="submit"]');
    await page.waitForSelector('button[data-act="new-project"]', { timeout: TIMEOUT });
    // Run as root (containers), Kiln runs programs as "nobody", which must enter the profile folders (as desktop smoke does in try.cjs).
    if (process.getuid?.() === 0) for (const d of ['', '/kiln', '/kiln/data', '/kiln/data/runs']) await chmod(userData + d, 0o755).catch(() => {});
    await page.click('button[data-act="new-project"]');
    await page.fill('#pd', `first-run-${Date.now()}`);
    await page.click('#pd-ok');
    await page.waitForFunction(() => location.hash === '#code', null, { timeout: TIMEOUT });

    const output = () => page.evaluate(() => [...document.querySelectorAll('.run-out .xterm-rows')].map((r) => r.innerText).join('\n'));
    const waitForOutput = (text) => page.waitForFunction(
      (t) => [...document.querySelectorAll('.run-out .xterm-rows')].some((r) => r.innerText.includes(t)),
      text,
      { timeout: TIMEOUT },
    );
    const dialogText = () => page.evaluate(() => document.querySelector('#layer .dialog')?.innerText ?? null);
    const newTab = async (code) => {
      await page.keyboard.press('Control+Alt+n');
      await page.waitForSelector('.monaco-editor', { timeout: TIMEOUT });
      await page.click('.monaco-editor .view-lines');
      await page.keyboard.type(code);
    };

    // 1. New tab, code, F5: the output shows and no dialog opens in between.
    await newTab('print("hello from kiln")');
    await page.keyboard.press('F5');
    await waitForOutput('hello from kiln');
    assert.equal(await dialogText(), null, 'running a new tab opens no dialog');
    assert.match(await output(), /Done in|Exited/, 'the run ends with a status line');

    // 2. Unknown text opens the language list; choosing Python runs the text as Python.
    await newTab('xyz qwe');
    await page.keyboard.press('F5');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    assert.match(await page.textContent('#layer'), /Which language is this\?/, 'the list asks which language');
    await page.locator('#qi-list .qi-row', { hasText: /^Python/ }).click();
    await waitForOutput('NameError');
    assert.match(await output(), /name 'xyz' is not defined/, 'the text ran as Python');

    // 3. Escape closes the language list without running anything, and focus goes back to the editor.
    await newTab('xyz qwe');
    await page.keyboard.press('F5');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#qi-input', { state: 'detached', timeout: TIMEOUT });
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.monaco-editor')), true, 'focus is back in the editor');

    // 4. An HTML tab asks to save, with the reason in plain words.
    await newTab('<!doctype html>');
    await page.keyboard.press('F5');
    await page.waitForSelector('#layer .dialog', { timeout: TIMEOUT });
    assert.match(await dialogText(), /A website needs a file name/, 'the HTML tab asks for a file name');
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
  }
});
