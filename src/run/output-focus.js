// When the program output takes the keyboard. A program that waits for input shows a prompt with no newline and then goes quiet.
// Pure, see output-focus.test.js.
// Quiet time before a prompt is assumed. 250 ms is too short: a program that prints a dot every 400 ms would take focus between dots.
export const QUIET_MS = 1000;
export function wantsOutputFocus({ endedLine, quietMs, running, typedInEditor }) {
  return !endedLine && running && !typedInEditor && quietMs >= QUIET_MS;
}
