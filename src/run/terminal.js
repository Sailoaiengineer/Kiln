// xterm.js wrapper with Kiln colours. onData gets typed input; onResize(cols, rows) fires after the host is refit.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

// VS Code Dark Modern terminal colours: background = --bg-panel, ANSI palette as in VS Code's Dark Modern theme.
const theme = {
  background: '#181818', foreground: '#CCCCCC', cursor: '#FFFFFF', cursorAccent: '#181818',
  selectionBackground: '#264F78',
  black: '#000000', red: '#CD3131', green: '#0DBC79', yellow: '#E5E510',
  blue: '#2472C8', magenta: '#BC3FBC', cyan: '#11A8CD', white: '#E5E5E5',
  brightBlack: '#666666', brightRed: '#F14C4C', brightGreen: '#23D18B', brightYellow: '#F5F543',
  brightBlue: '#3B8EEA', brightMagenta: '#D670D6', brightCyan: '#29B8DB', brightWhite: '#FFFFFF',
};

export function createTerminal(host, { onData, onResize, convertEol = false } = {}) {
  const term = new Terminal({
    convertEol, cursorBlink: true, cursorStyle: 'bar', scrollback: 5000, theme,
    fontFamily: 'Menlo, Monaco, Consolas, "Droid Sans Mono", "Courier New", ui-monospace, monospace', fontSize: 12, lineHeight: 1.25,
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
