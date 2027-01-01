// When the program output takes the keyboard. A program that waits for input shows a prompt with no newline and then goes quiet.
// Pure, see output-focus.test.js.
// Quiet time before a prompt is assumed. 250 ms is too short: a program that prints a dot every 400 ms would take focus between dots.
export const QUIET_MS = 1000;
export function wantsOutputFocus({ endedLine, quietMs, running, typedInEditor }) {
  return !endedLine && running && !typedInEditor && quietMs >= QUIET_MS;
}
// Keys that write or remove text. F5 and Ctrl+Enter also arrive in the editor, and pressing Run is not typing.
export const isTyping = (e) => !e.ctrlKey && !e.metaKey && (e.key.length === 1 || ['Enter', 'Backspace', 'Delete', 'Tab'].includes(e.key));
