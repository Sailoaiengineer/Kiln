// Claude desktop app integration: an "Install as app" button where Claude offers it, and Kiln's icon once installed.
import iconUrl from '../desktop/build/icon.png?inline';

export async function setupDesktop() {
  let desktop = null;
  try { desktop = await window.claude?.use?.('desktop'); } catch { return; }
  if (!desktop) return;
  if (desktop.app?.dock) { // inside the installed app's own window
    desktop.app.dock.setIcon(await squarePng(iconUrl)).catch(() => {});
    return;
  }
  const state = await desktop.install?.state().catch(() => 'unavailable');
  if (state !== 'available' && !(state === 'installed' && desktop.install.open)) return;
  if (localStorage.getItem('kiln.installHidden') === '1') return;
  const bar = document.createElement('div');
  bar.className = 'kiln-install';
  bar.innerHTML = `<img alt="" src="${iconUrl}"><span></span><button class="primary" type="button"></button><button class="x" type="button" aria-label="Hide">×</button>`;
  const label = bar.querySelector('span'), go = bar.querySelector('.primary');
  const show = (st) => {
    const open = st === 'installed';
    label.textContent = open ? 'Kiln is installed on this computer' : 'Use Kiln in its own window';
    go.textContent = open ? 'Open app' : 'Install as app';
    go.onclick = async () => {
      const r = await desktop.install[open ? 'open' : 'request']().catch(() => 'failed');
      if (r === 'installed') show('installed');
      if (r === 'opened') bar.remove();
    };
  };
  show(state);
  bar.querySelector('.x').onclick = () => { localStorage.setItem('kiln.installHidden', '1'); bar.remove(); };
  document.body.append(bar);
}

// The dock icon must be a square PNG under 256 KB.
function squarePng(src) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 256; c.getContext('2d').drawImage(img, 0, 0, 256, 256); res(c.toDataURL('image/png')); };
    img.src = src;
  });
}
