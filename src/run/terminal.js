// xterm.js wrapper with Kiln colours. onData gets typed input; onResize(cols, rows) fires after the host is refit.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

// Background = --bg-app, cursor = --accent. ANSI colours are tuned to stay readable on #0B1120.
const theme = {
  background: '#0B1120', foreground: '#E2E8F0', cursor: '#F97316', cursorAccent: '#0B1120',
  selectionBackground: 'rgba(249, 115, 22, 0.25)',
  black: '#334155', red: '#F87171', green: '#4ADE80', yellow: '#FACC15',
  blue: '#60A5FA', magenta: '#C4A1FF', cyan: '#5EEAD4', white: '#CBD5E1',
  brightBlack: '#94A3B8', brightRed: '#FCA5A5', brightGreen: '#86EFAC', brightYellow: '#FDE68A',
  brightBlue: '#93C5FD', brightMagenta: '#DDD6FE', brightCyan: '#A5F3FC', brightWhite: '#F8FAFC',
};

export function createTerminal(host, { onData, onResize, convertEol = false } = {}) {
  const term = new Terminal({
    convertEol, cursorBlink: true, cursorStyle: 'bar', scrollback: 5000, theme,
    fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace", fontSize: 12, lineHeight: 1.25,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  term.onData((d) => onData?.(d));
  term.onResize(({ cols, rows }) => onResize?.(cols, rows));

  let raf = 0;
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => fit.fit());
  });
  ro.observe(host);

  return {
    term,
    write: (data) => term.write(data),
    clear: () => term.reset(),
    focus: () => term.focus(),
    fit: () => fit.fit(),
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      term.dispose();
    },
  };
}
