// Viewer tab for a picture or other non-text file of a linked folder. A picture is fetched from the server and shown
// as an image. Any other file gets a plain note; its bytes are never fetched.
import { api } from '../api.js';
import { formatSize } from './other-files.js';
import './file-viewer.css';

let url = null; // object URL of the picture on screen, freed when the viewer is hidden or shows another file

export function hideFile(host) {
  if (url) URL.revokeObjectURL(url);
  url = null;
  host.hidden = true;
  host.replaceChildren();
}

// entry: { path, kind: 'picture' | 'file', size } from the server. current() says whether this file is still the one open.
export async function showFile(host, projectId, entry, current) {
  hideFile(host);
  host.hidden = false;
  const note = document.createElement('div');
  note.className = 'fv-note';
  note.textContent = `${entry.path} · ${formatSize(entry.size)}`;
  host.append(note);
  if (entry.kind !== 'picture') {
    host.append(Object.assign(document.createElement('p'), { className: 'fv-msg', textContent: 'Kiln does not open this kind of file. It stays in the folder as it is.' }));
    return;
  }
  let picture = null, problem = '';
  try {
    picture = URL.createObjectURL(await (await api('GET', `/api/folder/${projectId}/picture?path=${encodeURIComponent(entry.path)}`, undefined, { raw: true })).blob());
  } catch (err) { problem = err.message; }
  if (!current()) { if (picture) URL.revokeObjectURL(picture); return; }
  if (!picture) { host.append(Object.assign(document.createElement('p'), { className: 'fv-msg', textContent: problem })); return; }
  url = picture;
  const img = new Image();
  img.className = 'fv-img';
  img.alt = entry.path;
  img.onerror = () => { img.remove(); host.append(Object.assign(document.createElement('p'), { className: 'fv-msg', textContent: 'Kiln could not show this picture.' })); };
  img.src = picture;
  host.append(img);
}
