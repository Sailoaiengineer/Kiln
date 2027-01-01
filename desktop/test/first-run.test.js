// End-to-end test of a first run in the desktop app: a new tab, code typed in, F5, and the output shows
// with no dialog in between. An unknown text opens the language list; choosing a language runs it;
// an HTML tab asks for a file name. Same setup as e2e.test.js (Electron through Playwright, local mode).
// Needs a display: run it as `xvfb-run -a node --test test/first-run.test.js` on Linux without DISPLAY.
// The web app must be built first (`npm run build:web`), because local mode serves ../dist.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, chmod } from 'node:fs/promises';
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

async function launch() {
  const { _electron: electron } = require('playwright');
  const electronBinary = require('electron');
  if (!existsSync(join(desktopDir, '..', 'dist', 'index.html'))) {
    throw new Error('The web app is not built: run "npm run build:web" (or "npm run build" at the repo root) first.');
  }
  const root = await mkdtemp(join(tmpdir(), 'kiln-first-run-'));
  created.push(root);
  const userData = join(root, 'userData');
  await mkdir(userData, { recursive: true }); // empty: a real first start, with no choice of server made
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
  const { app, root, userData } = await launch();
  try {
    const page = await app.firstWindow({ timeout: TIMEOUT });
    // Local mode opens with no sign-in, on the last file. The start page is one click away at #hub.
    await page.waitForSelector('.monaco-editor', { timeout: TIMEOUT });
    await page.evaluate(() => { location.hash = 'hub'; });
    await page.waitForSelector('button[data-cmd="kiln.writeAndRun"]', { timeout: TIMEOUT });
    // Run as root (containers), Kiln runs programs as "nobody", which must enter the profile folders (as desktop smoke does in try.cjs).
    if (process.getuid?.() === 0) for (const d of [root, userData, join(userData, 'kiln'), join(userData, 'kiln', 'data'), join(userData, 'kiln', 'data', 'runs')]) await chmod(d, 0o755).catch(() => {});

    const output = () => page.evaluate(() => [...document.querySelectorAll('.run-out .xterm-rows')].map((r) => r.innerText).join('\n'));
    const waitForOutput = (text) => page.waitForFunction(
      (t) => [...document.querySelectorAll('.run-out .xterm-rows')].some((r) => r.innerText.includes(t)),
      text,
      { timeout: TIMEOUT },
    );
    const dialogText = () => page.evaluate(() => document.querySelector('#layer .dialog')?.innerText ?? null);
    const typeIntoNewTab = async (code) => {
      await page.waitForSelector('.monaco-editor', { timeout: TIMEOUT });
      await page.click('.monaco-editor .view-lines');
      await page.keyboard.type(code);
    };

    // 1. Start page: Write and run code opens a new tab; code, F5: the output shows and no dialog opens in between.
    await page.click('button[data-cmd="kiln.writeAndRun"]');
    await typeIntoNewTab('print("hello from kiln")');
    await page.waitForTimeout(500); // the editor sends its text to the server a moment after typing
    await page.keyboard.press('F5');
    await page.waitForTimeout(1500);
    assert.equal(await dialogText(), null, 'running a new tab opens no dialog');
    await waitForOutput('hello from kiln');
    assert.match(await output(), /Done in|Exited/, 'the run ends with a status line');
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.monaco-editor')), true, 'focus stays in the editor after a run');

    // File > New Text File opens the list of languages at once, and the pick shows in the status bar.
    await page.click('.tb-menu-btn:text-is("File")');
    await page.click('.menu-item:has-text("New Text File")');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    assert.equal(await page.getAttribute('#qi-input', 'placeholder'), 'Pick a language, or type to search');
    if (process.env.KILN_SHOT) await page.screenshot({ path: process.env.KILN_SHOT });
    await page.keyboard.type('javascr');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /JavaScript/.test(document.querySelector('#sb-lang')?.textContent ?? ''), null, { timeout: TIMEOUT });
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.monaco-editor')), true, 'ready to type after the pick');

    // 2. Unknown text opens the language list; typing python and Enter runs the text as Python.
    await page.keyboard.press('Control+Alt+n');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    await page.keyboard.press('Escape'); // plain text
    await page.waitForSelector('#qi-input', { state: 'detached', timeout: TIMEOUT });
    await typeIntoNewTab('xyz');
    await page.waitForTimeout(500); // the editor sends its text to the server a moment after typing
    await page.keyboard.press('F5');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    assert.equal(await page.getAttribute('#qi-input', 'placeholder'), 'Which language is this?', 'the list asks which language');
    await page.keyboard.type('python'); // typing filters the list; Enter picks the first row
    await page.keyboard.press('Enter');
    await waitForOutput('NameError');
    assert.match(await output(), /name 'xyz' is not defined/, 'the text ran as Python');

    // 3. Escape closes the language list without running anything, and focus goes back to the editor.
    await page.keyboard.press('Control+Alt+n');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    await page.keyboard.press('Escape'); // plain text
    await page.waitForSelector('#qi-input', { state: 'detached', timeout: TIMEOUT });
    await typeIntoNewTab('xyz');
    await page.waitForTimeout(500); // the editor sends its text to the server a moment after typing
    await page.keyboard.press('F5');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#qi-input', { state: 'detached', timeout: TIMEOUT });
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.monaco-editor')), true, 'focus is back in the editor');

    // 4. An HTML tab asks to save, with the reason in plain words.
    await page.keyboard.press('Control+Alt+n');
    await page.waitForSelector('#qi-input', { timeout: TIMEOUT });
    await page.keyboard.press('Escape'); // plain text
    await page.waitForSelector('#qi-input', { state: 'detached', timeout: TIMEOUT });
    await typeIntoNewTab('<!doctype html>');
    await page.waitForTimeout(500); // the editor sends its text to the server a moment after typing
    await page.keyboard.press('F5');
    await page.waitForSelector('#layer .dialog', { timeout: TIMEOUT });
    assert.match(await dialogText(), /Name this website so the preview can open it/, 'the HTML tab asks for a file name');
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
  }
});
