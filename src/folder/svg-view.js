// SVG files open as a picture in the viewer tab, with View Source to edit them as text. The picture is drawn from the
// file's text in the project document, as an <img> from a blob: URL. A browser never runs scripts, loads other files or
// follows links in an SVG shown that way, so an SVG from anywhere is safe to look at. Its text is never put into the page.
// No CSS import, so node:test can run it with a small stand-in for the page.

export const isSvg = (path) => /\.svg$/i.test(path ?? '');

let url = null; // the blob: URL on screen, freed when the viewer is hidden or shows another file

export function hideSvg() {
  if (url) URL.revokeObjectURL(url);
  url = null;
}

// host: the viewer element, already cleared. text: the file's text now. onSource(): show the text in the editor.
export function showSvg(host, path, text, onSource) {
  hideSvg();
  host.hidden = false;
  const note = document.createElement('div');
  note.className = 'fv-note';
  note.textContent = path;
  const source = document.createElement('button');
  source.type = 'button';
  source.className = 'btn ghost fv-source';
  source.textContent = 'View Source';
  source.title = 'Edit the SVG as text';
  source.onclick = () => onSource();
  host.append(note, source);
  if (!text?.trim()) { host.append(msg('This SVG file is empty. View Source to write it.')); return; }
  url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  const img = new Image();
  img.className = 'fv-img';
  img.alt = path;
  img.onerror = () => { img.remove(); host.append(msg('Kiln could not draw this SVG. View Source to check its text.')); };
  img.src = url;
  host.append(img);
}

const msg = (text) => Object.assign(document.createElement('p'), { className: 'fv-msg', textContent: text });
