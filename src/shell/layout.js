// Side bar width: drag the sash (or use the arrow keys) to resize; the width is remembered per browser.
export const SIDEBAR_MIN = 170;
export const SIDEBAR_KEY = 'kiln.sidebarW';

// Between 170px and half the window.
export const clampSidebarW = (w, vw) => Math.round(Math.min(Math.max(w, SIDEBAR_MIN), vw * 0.5));

export function initSideSash(sash, shell, sidebar, storage = localStorage) {
  const apply = (w) => shell.style.setProperty('--sidebar-w', w + 'px');
  const saved = Number(storage.getItem(SIDEBAR_KEY));
  if (saved) apply(clampSidebarW(saved, innerWidth));
  let dragging = false;
  const save = () => storage.setItem(SIDEBAR_KEY, String(Math.round(sidebar.getBoundingClientRect().width)));
  sash.addEventListener('pointerdown', (e) => { dragging = true; sash.setPointerCapture(e.pointerId); sash.classList.add('drag'); });
  sash.addEventListener('pointermove', (e) => {
    if (dragging) apply(clampSidebarW(e.clientX - sidebar.getBoundingClientRect().left, innerWidth));
  });
  const end = () => { if (!dragging) return; dragging = false; sash.classList.remove('drag'); save(); };
  sash.addEventListener('pointerup', end);
  sash.addEventListener('pointercancel', end);
  sash.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    apply(clampSidebarW(sidebar.getBoundingClientRect().width + (e.key === 'ArrowRight' ? 10 : -10), innerWidth));
    save();
  });
}
