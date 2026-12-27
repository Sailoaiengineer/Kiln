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

// The text the server compares with: Kiln's text with LF line ends.
export const canonText = (text) => text.replace(/\r\n/g, '\n');

// SHA-256 in hex of a text (UTF-8), the hash Save sends with the path of the open file.
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
