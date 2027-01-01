// Real-app test driver (Windows): starts the desktop app with a throwaway profile and drives it over the DevTools protocol.
// Not a unit test and not run by `npm test`. Usage, from the repo root, after `npm run build`:
//   $env:KILN_ENGINE_DIR = "<unpacked engine>"   (or run `npm run fetch-engine` in desktop/ first)
//   node desktop/test-e2e/drive.mjs <work folder> [ext]
// <work folder> gets a run-<time> folder with the profile, the project folders and screenshots.
// "ext" also installs the test extension: <work folder>/fixture if it exists (a ready extensions folder),
// otherwise desktop/test-e2e/test-extension, copied in as kiln-test.hello-0.0.1.
import { spawn, execFileSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const W = process.argv[2], withExt = process.argv.includes('ext');
if (!W || W === 'ext') { console.error('usage: node desktop/test-e2e/drive.mjs <work folder> [ext]'); process.exit(2); }
const repo = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const engineDir = process.env.KILN_ENGINE_DIR ?? path.join(repo, 'desktop', 'engine');
const run = path.join(W, 'run-' + Date.now()), ud = path.join(run, 'ud'); fs.mkdirSync(path.join(run, 'home'), { recursive: true }); fs.mkdirSync(ud);
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mode: 'local', servers: [], activeServer: null }));
if (withExt) {
  const fixture = path.join(W, 'fixture');
  if (fs.existsSync(fixture)) fs.cpSync(fixture, path.join(ud, 'extensions/extensions'), { recursive: true });
  else fs.cpSync(fileURLToPath(new URL('./test-extension', import.meta.url)), path.join(ud, 'extensions/extensions/kiln-test.hello-0.0.1'), { recursive: true });
}
const env = { ...process.env, KILN_ENGINE_DIR: engineDir, KILN_PROJECTS_DIR: path.join(run, 'home', 'Kiln Projects') }; delete env.ELECTRON_RUN_AS_NODE;
const port = 9333 + Math.floor(Math.random() * 500);
const app = spawn(repo + '/desktop/node_modules/electron/dist/electron.exe', [`--remote-debugging-port=${port}`, `--user-data-dir=${ud}`, repo + '/desktop'], { env });
let out = ''; app.stdout.on('data', (d) => out += d); app.stderr.on('data', (d) => out += d);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// closing: set once the driver itself asks Kiln to close (Browser.close), so an exit before that is Kiln's own doing.
let closing = null; const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
app.on('exit', (c, sig) => console.log('APP EXIT', at(), c, sig, closing ? `(after the driver closed it: ${closing})` : '(ON ITS OWN, the driver did not close it)', out.slice(-3000)));
let ws, id = 0; const pend = new Map(), logs = {};
async function connect() { for (let i = 0; i < 60; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.startsWith('http://127')); if (t) { ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => ws.onopen = r); break; } } catch {} await wait(500); }
  if (!ws) throw new Error('no page\n' + out);
  ws.onclose = () => { console.log('PAGE CLOSED', at()); for (const f of pend.values()) f({ error: { message: 'DevTools connection closed' } }); pend.clear(); };
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { pend.get(d.id)?.(d); pend.delete(d.id); } else { let k; if (d.method === 'Runtime.exceptionThrown') k = 'EXC ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) k = d.params.type + ' ' + d.params.args.map((a) => a.value ?? a.description).join(' '); if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') k = 'LOG ' + d.params.entry.text + ' ' + (d.params.entry.url ?? '');
    // Events that explain a lost page: printed at once, with the time, because the run may end right after.
    if (d.method === 'Inspector.targetCrashed') console.log('PAGE CRASHED', at());
    if (d.method === 'Inspector.detached') console.log('DEVTOOLS DETACHED', at(), d.params.reason);
    if (d.method === 'Runtime.executionContextsCleared') console.log('PAGE CONTEXTS CLEARED (reload or new page)', at());
    if (d.method === 'Page.frameNavigated' && !d.params.frame.parentId) console.log('PAGE LOADED', at(), d.params.frame.url.replace(/[?#].*/, '')); if (k) { k = k.replace(/tkn=\w+/g, 'tkn=…').slice(0, 420); logs[k] = (logs[k] || 0) + 1; } } };
  await cdp('Runtime.enable'); await cdp('Log.enable'); await cdp('Page.enable'); await cdp('Inspector.enable'); }
// A DevTools error answer ({ error }) comes back as a value, never a throw: before, js() read r.result of an error answer,
// threw, and the catch below closed Kiln with Browser.close, which looked like Kiln quitting by itself (exit code 0).
const cdp = (method, params = {}) => new Promise((r) => { if (ws.readyState !== WebSocket.OPEN) return r({ error: { message: 'DevTools connection closed' } }); const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const cdpErr = (r, what) => { const m = `CDP ERROR ${what}: ${r.error.message}`; logs[m] = (logs[m] || 0) + 1; return m; };
export const js = async (s) => { const r = await cdp('Runtime.evaluate', { expression: `(async()=>{${s}})()`, awaitPromise: true, returnByValue: true }); if (r.error) return cdpErr(r, 'evaluate'); if (r.result.exceptionDetails) return 'THREW ' + r.result.exceptionDetails.exception?.description; return r.result.result.value; };
const shot = async (n) => { const r = await cdp('Page.captureScreenshot'); if (r.error) return say('no screenshot', n, cdpErr(r, 'screenshot')); fs.writeFileSync(path.join(W, n + '.png'), Buffer.from(r.result.data, 'base64')); };
const until = async (s, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await js('return ' + s); if (v && !/^(THREW|CDP ERROR)/.test(String(v))) return v; await wait(200); } return 'TIMEOUT ' + s; };
const key = async (k, code, mod, vk) => { for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: k, code, modifiers: mod, windowsVirtualKeyCode: vk }); };
const say = (...a) => console.log(at(), ...a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)));
try {
  await connect();
  await until(`!!document.querySelector('[data-act=sign-mode]')`); await js(`document.querySelector('[data-act=sign-mode]').click()`); await wait(300);
  await js(`const f=document.querySelector('form[data-form=signup]');f.name.value='T';for(const [n,v] of [['name','Tester'],['email','t@kiln.test'],['password','test-password-123']])f.querySelector('[name='+n+']').value=v;f.requestSubmit()`);
  say('signed in', await until(`!!document.querySelector('.shell')`)); await wait(800);
  await js(`location.hash='code'`);
  say('vscode editor on', await until(`!!document.querySelector('.vs-on')`, 25000)); await wait(3000);
  say('tabs', await js(`return [...document.querySelectorAll('#vs-editor .tab')].map(e=>e.innerText.trim())`), 'tree', await js(`return document.querySelector('#tree').innerText.replace(/\\n+/g,' | ')`)); await shot('1-code');
  say('first file', await js(`return document.querySelector('#vs-editor').innerText.slice(0,200)+' |hash '+location.hash+' |box '+JSON.stringify(document.querySelector('#vs-editor').getBoundingClientRect())+' |cls '+document.querySelector('#vs-editor').className`)); await wait(3000); say('later tabs', await js(`return document.querySelector('#tree').innerText.slice(0,40)`)); say('LOGS1', logs); say('openErr', await js(`const c=document.querySelectorAll('.notification-toast');return [...c].map(e=>e.innerText).join('/')`)); say('dialog', await js(`return document.querySelector('.monaco-dialog-box')?.innerText.replace(/\\n+/g,' | ')??''`));
  const proj = path.join(run, 'home', 'Kiln Projects'); say('folders', fs.existsSync(proj) ? fs.readdirSync(proj) : 'NONE');
  const folder = path.join(proj, fs.readdirSync(proj)[0]); say('files', fs.readdirSync(folder));
  say('Ctrl+Shift+X'); await key('X', 'KeyX', 10, 88); say('rail', await js(`return [...document.querySelectorAll('.rail a')].map(a=>a.getAttribute('aria-label')+(a.classList.contains('on')?'*':''))`));
  say('store', await until(`document.querySelectorAll('#view-ext .extension-list-item').length>3 && [...document.querySelectorAll('#view-ext .extension-list-item')].slice(0,3).map(e=>e.innerText.replace(/\\s+/g,' ').slice(0,50))`, 12000)); await shot('2-store');
  fs.writeFileSync(path.join(folder, 'ai.txt'), 'BAD from disk'); say('disk->kiln', await until(`document.querySelector('#tree').innerText.includes('ai.txt')`));
  await js(`location.hash='code'`); await wait(300); await js(`[...document.querySelectorAll('#tree [data-act=file]')].find(b=>b.dataset.path==='ai.txt').click()`);
  say('opened', await until(`[...document.querySelectorAll('#vs-editor .view-line')].some(l=>l.innerText.includes('BAD'))`));
  await js(`document.querySelector('#vs-editor .monaco-editor .native-edit-context, #vs-editor .monaco-editor textarea').focus()`); await key('End', 'End', 2, 35); await cdp('Input.insertText', { text: ' typed' }); await wait(2000);
  say('typed->disk', fs.readFileSync(path.join(folder, 'ai.txt'), 'utf8'));
  if (withExt) { await wait(1000);
    say('ext icon', await js(`return [...document.querySelectorAll('.rail a[data-view]')].map(a=>a.getAttribute('aria-label'))`), 'status', await js(`return document.querySelector('#sb-ext').innerText.replace(/\\n+/g,' | ')`), 'squiggles', await js(`return document.querySelectorAll('.squiggly-error').length`));
    await js(`document.querySelector('.rail a[data-view]')?.click()`); await wait(3000); await shot('3-ext');
    say('webview frames', (await cdp('Page.getFrameTree')).result.frameTree.childFrames?.length ?? 0);
    await key('P', 'KeyP', 10, 80); await wait(400); await cdp('Input.insertText', { text: 'Hello: Write' }); await wait(500); say('palette', await js(`return document.querySelector('.qi-list, .qi')?.innerText.replace(/\\n+/g,' | ').slice(0,120)`)); await key('Enter', 'Enter', 0, 13);
    say('ext file in kiln', await until(`document.querySelector('#tree').innerText.includes('from-ext.txt')`)); await shot('4-ext');
  }
  if (withExt) {
    say('uri handler', await js(`return 'n/a'`)); const main = await until('true');
    execFileSync(repo + '/desktop/node_modules/electron/dist/electron.exe', [`--user-data-dir=${ud}`, repo + '/desktop', 'kiln://kiln-test.hello/cb?code=42'], { env }); await wait(1500);
    say('uri dialog', await js(`return document.querySelector('.monaco-dialog-box')?.innerText.replace(/\\n+/g,' | ').slice(0,200)??'none'`)); await js(`[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(b=>/open/i.test(b.innerText))?.click()`); await wait(1000);
    say('uri got', fs.existsSync(path.join(folder,'uri.txt')) ? fs.readFileSync(path.join(folder,'uri.txt'),'utf8') : 'NOT RECEIVED');
    say('secret first run', fs.readFileSync(path.join(folder,'secret.txt'),'utf8'));
    await cdp('Page.reload'); await wait(1000); await until(`!!document.querySelector('.vs-on')`, 25000); await wait(4000);
    say('secret after restart', fs.readFileSync(path.join(folder,'secret.txt'),'utf8')); await shot('5-reload');
  }
  say('quickopen'); await key('p', 'KeyP', 2, 80); await wait(500); say(await js(`return document.querySelector('.qi-list, .qi')?.innerText.replace(/\\n+/g,' | ').slice(0,160)??'none'`)); await key('Escape', 'Escape', 0, 27);
  closing = 'all steps done';
} catch (e) { say('DRIVER', e.stack); closing = 'the driver failed: ' + e.message; }
say('LOGS', JSON.stringify(logs, null, 1)); say('MAIN', out.replace(/DevTools.*\n/g, '').slice(-1200));
const kids = () => execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(run)}*' -and $_.Name -match 'node|electron' }).Count`]).toString().trim();
say('closing Kiln:', closing); try { await Promise.race([cdp('Browser.close'), wait(1500)]); } catch {} await wait(4000); say('left running after quit', kids()); app.kill(); process.exit(0);
