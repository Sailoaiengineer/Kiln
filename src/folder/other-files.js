// Pure helpers for the pictures and other non-text files of a linked folder. No DOM, so node:test runs them.
// Kiln never loads their bytes into the editor; the viewer shows a picture, and a plain note for the rest.

// Bytes as a short size for people: "512 B", "1.5 KB", "12 MB".
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  let n = bytes / 1024, i = 0;
  while (n >= 1024 && i < 2) { n /= 1024; i++; }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${['KB', 'MB', 'GB'][i]}`;
}
