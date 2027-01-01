// Decides which editor this session uses. In the desktop app with "This computer", Kiln's server runs an extension engine and the
// editor is VS Code's own (workbench.js). Everywhere else it is Kiln's collaborative editor (../editor.js).
import { post } from '../api.js';

let started = null;
export let hostError = ''; // why extensions are off, for the Extensions view

export function startEditor(projectId, hooks) {
  return (started ??= load(projectId, hooks));
}

async function load(projectId, hooks) {
  let host = null;
  if (window.kilnDesktop) {
    try { host = await post(`/api/projects/${encodeURIComponent(projectId)}/exthost`); } catch (e) { hostError = e.message; }
  } else hostError = 'Extensions work in the Kiln desktop app, with "This computer" selected.';
  if (!host) return import('../editor.js');
  try {
    const wb = await import('./workbench.js');
    await wb.start({ ...host, projectId }, hooks);
    return wb;
  } catch (e) {
    console.error('[extensions]', e);
    hostError = `Extensions could not start: ${e.message}`;
    document.getElementById('vs-root')?.remove(); // a half-started workbench would sit over Kiln's editor
    return import('../editor.js');
  }
}

// The Monaco instance and editor module already running, for the history and source control diffs.
export async function loadMonaco() {
  const ed = started ? await started : await import('../editor.js');
  return { ed, m: ed.monaco ?? await import('monaco-editor') };
}
