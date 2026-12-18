// Pure window-bounds logic. Electron objects (displays, BrowserWindow) are passed in, never imported.
const MIN_WIDTH = 960;
const MIN_HEIGHT = 600;
const TITLE_HEIGHT = 40;
const MIN_OVERLAP_WIDTH = 100;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// Upper bound wins over the minimum: on a screen smaller than 960x600 the window fills the work area.
const fit = (size, max, min) => Math.min(Math.max(size, min), max);

export function restoreBounds(saved, displays = [], defaults = { width: 1440, height: 900 }) {
  const s = saved ?? {};
  const maximized = s.maximized === true;
  const width0 = isNum(s.width) ? s.width : defaults.width;
  const height0 = isNum(s.height) ? s.height : defaults.height;
  if (!displays.length) return { width: Math.max(width0, MIN_WIDTH), height: Math.max(height0, MIN_HEIGHT), maximized };

  if (isNum(s.x) && isNum(s.y)) {
    for (const { workArea: wa } of displays) {
      const width = fit(width0, wa.width, MIN_WIDTH);
      const height = fit(height0, wa.height, MIN_HEIGHT);
      const overlapX = Math.min(s.x + width, wa.x + wa.width) - Math.max(s.x, wa.x);
      const overlapY = Math.min(s.y + TITLE_HEIGHT, wa.y + wa.height) - Math.max(s.y, wa.y);
      if (overlapX >= MIN_OVERLAP_WIDTH && overlapY >= TITLE_HEIGHT) return { x: s.x, y: s.y, width, height, maximized };
    }
  }

  const { workArea: wa } = displays.find((d) => d.primary) ?? displays[0];
  const width = fit(width0, wa.width, MIN_WIDTH);
  const height = fit(height0, wa.height, MIN_HEIGHT);
  return {
    x: wa.x + Math.round((wa.width - width) / 2),
    y: wa.y + Math.round((wa.height - height) / 2),
    width,
    height,
    maximized,
  };
}

export function trackWindow(win, onSave, { delayMs = 500 } = {}) {
  const DEBOUNCED = ['resize', 'move', 'maximize', 'unmaximize'];
  let timer = null;

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (win.isDestroyed?.()) return;
    const { x, y, width, height } = win.getNormalBounds();
    onSave({ x, y, width, height, maximized: win.isMaximized() });
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
  };

  for (const ev of DEBOUNCED) win.on(ev, schedule);
  win.on('close', flush);

  return function dispose() {
    clearTimeout(timer);
    timer = null;
    for (const ev of DEBOUNCED) win.removeListener(ev, schedule);
    win.removeListener('close', flush);
  };
}
