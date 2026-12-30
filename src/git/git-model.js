// Pure helpers for the Git section in Source Control (git-view.js). The server side is server/modules/folder/git.js.

// "just now", "5 minutes ago", "3 hours ago", "2 days ago", then the date.
export function when(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  const n = (v, word) => `${v} ${word}${v === 1 ? '' : 's'} ago`;
  if (s < 60) return 'just now';
  if (s < 3600) return n(Math.floor(s / 60), 'minute');
  if (s < 86400) return n(Math.floor(s / 3600), 'hour');
  if (s < 7 * 86400) return n(Math.floor(s / 86400), 'day');
  return new Date(ms).toISOString().slice(0, 10);
}

// What can be done to commit i of info.commits (newest first). Revert works on any plain commit; Undo Commit only on
// the newest one, when it was never pushed and has a commit before it. The server checks the same again.
export function undoChoices(info, i) {
  const c = info.commits[i];
  if (!c) return { revert: false, undoLast: false };
  return { revert: !c.merge && !c.first, undoLast: i === 0 && !c.pushed && !c.first && !!info.branch };
}

// The question before Undo Commit, and before Revert.
export const undoLastText = (c) => `"${c.subject}" is taken out of the history. Its changes stay in your files, ready to commit again. It was never pushed, so nobody else has it.`;
export const revertText = (c) => `A new commit is added that takes back the changes of "${c.subject}". The history keeps both, so this is safe even after a push.`;
