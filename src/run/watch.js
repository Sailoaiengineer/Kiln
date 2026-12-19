// Watch a teammate's shared terminal: attach, replay the scrollback, stream live output, show who is in it.
// Draws into `host` (a run-view element). The server decides who may type; the client only offers typing when the role allows it.
import { on, request, send } from '../realtime.js';
import { icon } from '../icons.js';
import { createTerminal } from './terminal.js';
import { canTypeIn, watchLabel, peopleLine } from './sharing.js';
import './run.css';

const DIM = (s) => `\x1b[90m${s}\x1b[39m`;
const REASON = { off: 'the owner stopped sharing', access: 'your access to this project changed' };

// getRole and getMe are read on every redraw, so a role change shows up without reopening the tab.
export function openWatch(host, { termId, owner, getRole, getMe, onClose }) {
  host.innerHTML = `
    <div class="run-watch-head">
      <span class="run-watch-label" role="status"></span>
      <span class="run-people"></span>
      <button class="icon-btn" data-act="close-watch" aria-label="Stop watching" title="Stop watching">${icon('x', 14)}</button>
    </div>
    <div class="run-xterm run-watch-xterm"></div>`;
  const labelEl = host.querySelector('.run-watch-label');
  const peopleEl = host.querySelector('.run-people');
  host.querySelector('[data-act=close-watch]').addEventListener('click', () => onClose?.());

  let mode = 'view', people = [], ready = false, ended = null, closed = false;
  const held = []; // output that arrives before the attach reply is handled
  const canType = () => !ended && canTypeIn(mode, getRole());

  const pty = createTerminal(host.querySelector('.run-watch-xterm'), {
    onData: (d) => { if (canType()) send({ t: 'term.input', termId, data: d }); },
  });

  const draw = () => {
    const typing = canType();
    labelEl.textContent = ended ? `Not watching ${owner.name}'s terminal` : watchLabel(owner.name, mode, getRole());
    labelEl.classList.toggle('typing', typing);
    peopleEl.textContent = peopleLine(people, getMe().id);
    // Read-only watchers get a still cursor and no keyboard focus, so typing does not look like it goes somewhere.
    pty.term.options.disableStdin = !typing;
    pty.term.options.cursorBlink = typing;
  };

  const end = (text) => {
    if (ended) return;
    ended = text;
    pty.write(`\r\n${DIM(text)}\r\n`);
    draw();
  };

  const onMsg = (m) => {
    if (m.termId !== termId) return;
    if (m.t === 'term.output') pty.write(m.data);
    else if (m.t === 'term.people') { mode = m.mode; people = m.people; draw(); }
    else if (m.t === 'term.detached') end(`Stopped watching: ${REASON[m.reason] ?? 'sharing ended'}`);
    else if (m.t === 'term.exit') end('Session ended');
  };
  const handle = (m) => (ready ? onMsg(m) : held.push(m));
  const offs = ['term.output', 'term.people', 'term.detached', 'term.exit'].map((t) => on(t, handle));
  offs.push(on('rt.close', () => end('Disconnected')));

  draw();
  request({ t: 'term.attach', termId }).then((r) => {
    if (closed) return;
    mode = r.mode;
    people = r.people;
    ready = true;
    pty.write(r.scrollback);
    for (const m of held.splice(0)) onMsg(m);
    draw();
  }, (e) => { if (!closed) end(`Could not open: ${e.message}`); });

  return {
    focus: () => pty.focus(),
    close() {
      closed = true;
      offs.forEach((off) => off());
      // Tell the server to stop sending output, unless the session already ended on its side.
      if (!ended) request({ t: 'term.detach', termId }).catch(() => {});
      pty.dispose();
    },
  };
}
