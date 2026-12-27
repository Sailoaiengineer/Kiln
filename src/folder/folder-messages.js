// What the folder link tells the person, in plain words. Pure, so it is tested without the page.
const where = (e) => (e.path ? `${e.path}: ` : '');

// Toast for a Save on a linked project. "Saved" only when the disk has the file.
export function folderSaveToast(result) {
  const errors = result?.errors ?? [];
  if (errors.length === 0) return { text: 'Saved to the folder.', icon: 'circle-check' };
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : '';
  return { text: `Not saved. ${where(errors[0])}${errors[0].message}${more}`, icon: 'triangle-alert' };
}

// Toasts for what the server pushes after a background write: copies made, and errors that appeared.
export function folderStatusToasts({ errors = [], notices = [] } = {}) {
  return [
    ...notices.map((text) => ({ text, icon: 'info' })),
    ...errors.map((e) => ({ text: `Not saved. ${where(e)}${e.message}`, icon: 'triangle-alert' })),
  ];
}
