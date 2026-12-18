import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { restoreBounds, trackWindow } from '../window-state.js';

const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1080 }, primary: true };
const secondary = { workArea: { x: 1920, y: 0, width: 1920, height: 1080 } };
const DEFAULTS = { width: 1440, height: 900 };
// Centered 1440x900 on the 1920x1080 primary: x = 240, y = 90
const CENTERED_1440 = { x: 240, y: 90, width: 1440, height: 900, maximized: false };

describe('restoreBounds keeps saved bounds when the title bar is visible', () => {
  const cases = [
    ['fully on primary', { x: 100, y: 50, width: 1200, height: 800, maximized: false }, [primary],
      { x: 100, y: 50, width: 1200, height: 800, maximized: false }],
    ['fully on secondary display', { x: 2000, y: 100, width: 1200, height: 800 }, [primary, secondary],
      { x: 2000, y: 100, width: 1200, height: 800, maximized: false }],
    ['partially off the left edge (440px visible)', { x: -1000, y: 100, width: 1440, height: 900 }, [primary],
      { x: -1000, y: 100, width: 1440, height: 900, maximized: false }],
    ['partially off the right edge', { x: 1800, y: 100, width: 1440, height: 900 }, [primary],
      { x: 1800, y: 100, width: 1440, height: 900, maximized: false }],
    ['title strip exactly 40px inside the bottom edge', { x: 100, y: 1040, width: 1200, height: 800 }, [primary],
      { x: 100, y: 1040, width: 1200, height: 800, maximized: false }],
    ['title strip at the top edge', { x: 100, y: 0, width: 1200, height: 800 }, [primary],
      { x: 100, y: 0, width: 1200, height: 800, maximized: false }],
  ];
  for (const [name, saved, displays, want] of cases) {
    it(name, () => assert.deepEqual(restoreBounds(saved, displays, DEFAULTS), want));
  }
});

describe('restoreBounds centers on the primary display when the title bar is not visible', () => {
  const cases = [
    ['no saved state', undefined, [primary], CENTERED_1440],
    ['null saved state', null, [primary], CENTERED_1440],
    ['monitor unplugged (saved x on a missing display)', { x: 2500, y: 100, width: 1200, height: 800 }, [primary],
      { x: 360, y: 140, width: 1200, height: 800, maximized: false }],
    ['only 99px horizontal overlap', { x: -1341, y: 100, width: 1440, height: 900 }, [primary], CENTERED_1440],
    ['title strip only 39px visible at the bottom edge', { x: 100, y: 1041, width: 1200, height: 800 }, [primary],
      { x: 360, y: 140, width: 1200, height: 800, maximized: false }],
    ['title strip mostly above the top edge', { x: 100, y: -30, width: 1200, height: 800 }, [primary],
      { x: 360, y: 140, width: 1200, height: 800, maximized: false }],
    ['no x/y saved, size kept', { width: 1200, height: 800 }, [primary],
      { x: 360, y: 140, width: 1200, height: 800, maximized: false }],
    ['saved on a display that is gone, primary flag used', { x: 9000, y: 100, width: 1440, height: 900 },
      [secondary, primary], CENTERED_1440],
    ['no primary flag: first display used', { x: 9000, y: 100, width: 1440, height: 900 },
      [secondary, { workArea: primary.workArea }], { x: 1920 + 240, y: 90, width: 1440, height: 900, maximized: false }],
  ];
  for (const [name, saved, displays, want] of cases) {
    it(name, () => assert.deepEqual(restoreBounds(saved, displays, DEFAULTS), want));
  }
});

describe('restoreBounds clamps size to [960x600, work area]', () => {
  const cases = [
    ['too large for the screen', { x: 0, y: 0, width: 5000, height: 3000 }, [primary],
      { x: 0, y: 0, width: 1920, height: 1080, maximized: false }],
    ['too small', { x: 100, y: 100, width: 300, height: 200 }, [primary],
      { x: 100, y: 100, width: 960, height: 600, maximized: false }],
    ['bigger than a small laptop screen', { x: 0, y: 0, width: 1800, height: 1000 }, [{ workArea: { x: 0, y: 0, width: 1280, height: 720 }, primary: true }],
      { x: 0, y: 0, width: 1280, height: 720, maximized: false }],
    ['screen smaller than the minimum: work area wins', { x: 0, y: 0, width: 300, height: 300 }, [{ workArea: { x: 0, y: 0, width: 800, height: 500 }, primary: true }],
      { x: 0, y: 0, width: 800, height: 500, maximized: false }],
    ['default size clamped to a small screen', undefined, [{ workArea: { x: 0, y: 0, width: 1280, height: 720 }, primary: true }],
      { x: 0, y: 0, width: 1280, height: 720, maximized: false }],
  ];
  for (const [name, saved, displays, want] of cases) {
    it(name, () => assert.deepEqual(restoreBounds(saved, displays, DEFAULTS), want));
  }
});

describe('restoreBounds maximized and defaults', () => {
  it('keeps maximized with visible bounds', () => {
    assert.deepEqual(
      restoreBounds({ x: 100, y: 50, width: 1200, height: 800, maximized: true }, [primary], DEFAULTS),
      { x: 100, y: 50, width: 1200, height: 800, maximized: true });
  });
  it('keeps maximized when the saved position is off-screen', () => {
    assert.deepEqual(
      restoreBounds({ x: 5000, y: 50, width: 1200, height: 800, maximized: true }, [primary], DEFAULTS),
      { x: 360, y: 140, width: 1200, height: 800, maximized: true });
  });
  it('treats non-boolean maximized as false', () => {
    assert.equal(restoreBounds({ x: 0, y: 0, width: 1200, height: 800, maximized: 'yes' }, [primary], DEFAULTS).maximized, false);
  });
  it('uses the given defaults for missing size', () => {
    assert.deepEqual(restoreBounds({ x: 100, y: 100 }, [primary], { width: 1000, height: 700 }),
      { x: 100, y: 100, width: 1000, height: 700, maximized: false });
  });
  it('ignores non-finite saved sizes and falls back to defaults', () => {
    assert.deepEqual(restoreBounds({ x: 100, y: 100, width: NaN, height: Infinity }, [primary], DEFAULTS),
      { x: 100, y: 100, width: 1440, height: 900, maximized: false });
  });
  it('ignores non-finite saved position and centers', () => {
    assert.deepEqual(restoreBounds({ x: NaN, y: 100, width: 1200, height: 800 }, [primary], DEFAULTS),
      { x: 360, y: 140, width: 1200, height: 800, maximized: false });
  });
  it('no displays: returns size with the minimum applied and no position', () => {
    assert.deepEqual(restoreBounds({ x: 100, y: 100, width: 500, height: 400 }, [], DEFAULTS),
      { width: 960, height: 600, maximized: false });
    assert.deepEqual(restoreBounds(undefined, [], DEFAULTS), { width: 1440, height: 900, maximized: false });
  });
});

// Fake BrowserWindow: an EventEmitter with the four methods trackWindow uses.
function fakeWin(bounds, maximized = false) {
  const w = new EventEmitter();
  w.bounds = bounds;
  w.max = maximized;
  w.destroyed = false;
  w.getNormalBounds = () => ({ ...w.bounds });
  w.isMaximized = () => w.max;
  w.isDestroyed = () => w.destroyed;
  return w;
}
const B1 = { x: 0, y: 0, width: 1000, height: 700 };
const B2 = { x: 10, y: 20, width: 1100, height: 760 };

describe('trackWindow', () => {
  it('debounces move and resize bursts into one save with the latest bounds', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1);
    trackWindow(w, (s) => saves.push(s));
    w.bounds = { ...B2, x: 10 }; w.emit('move');
    t.mock.timers.tick(300);
    w.bounds = { ...B2, x: 20 }; w.emit('resize');
    t.mock.timers.tick(300);
    assert.equal(saves.length, 0);
    t.mock.timers.tick(200);
    assert.deepEqual(saves, [{ x: 20, y: 20, width: 1100, height: 760, maximized: false }]);
    t.mock.timers.tick(5000);
    assert.equal(saves.length, 1);
  });

  it('uses the custom delayMs', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1);
    trackWindow(w, (s) => saves.push(s), { delayMs: 100 });
    w.emit('resize');
    t.mock.timers.tick(99);
    assert.equal(saves.length, 0);
    t.mock.timers.tick(1);
    assert.equal(saves.length, 1);
  });

  it('saves maximized state with the normal (pre-maximize) bounds', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1);
    trackWindow(w, (s) => saves.push(s));
    w.max = true; w.emit('maximize');
    t.mock.timers.tick(500);
    assert.deepEqual(saves, [{ ...B1, maximized: true }]);
    w.max = false; w.emit('unmaximize');
    t.mock.timers.tick(500);
    assert.deepEqual(saves.at(-1), { ...B1, maximized: false });
  });

  it('flushes immediately on close, without waiting for the debounce, and cancels the pending timer', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1);
    trackWindow(w, (s) => saves.push(s));
    w.bounds = B2; w.emit('resize');
    w.emit('close');
    assert.deepEqual(saves, [{ ...B2, maximized: false }]);
    t.mock.timers.tick(5000);
    assert.equal(saves.length, 1);
  });

  it('close with nothing pending still saves once', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1, true);
    trackWindow(w, (s) => saves.push(s));
    w.emit('close');
    assert.deepEqual(saves, [{ ...B1, maximized: true }]);
  });

  it('does not save from a timer after the window was destroyed', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1);
    trackWindow(w, (s) => saves.push(s));
    w.emit('resize');
    w.destroyed = true;
    t.mock.timers.tick(500);
    assert.equal(saves.length, 0);
  });

  it('dispose removes all listeners and cancels a pending save', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const saves = [];
    const w = fakeWin(B1);
    const dispose = trackWindow(w, (s) => saves.push(s));
    w.emit('resize');
    dispose();
    t.mock.timers.tick(500);
    w.emit('move'); w.emit('close');
    t.mock.timers.tick(500);
    assert.equal(saves.length, 0);
    for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'close']) assert.equal(w.listenerCount(ev), 0, ev);
  });
});
