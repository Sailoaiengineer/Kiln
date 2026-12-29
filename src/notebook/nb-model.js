// Jupyter notebooks (.ipynb, nbformat 4) as plain data: read, write back the way Jupyter does, cells and outputs.
// Pure, so it is tested without a page.

export const NEW_NOTEBOOK = {
  cells: [],
  metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } },
  nbformat: 4,
  nbformat_minor: 5,
};

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
const joinSource = (s) => (Array.isArray(s) ? s.join('') : typeof s === 'string' ? s : '');

// { nb } or { error } (a sentence for the person). An empty file is a new notebook.
export function parseNotebook(text) {
  if (!text.trim()) return { nb: structuredClone(NEW_NOTEBOOK) };
  let nb;
  try { nb = JSON.parse(text); } catch { return { error: 'This notebook is not valid JSON, so Kiln cannot show its cells. Open it as text to fix it.' }; }
  if (!nb || typeof nb !== 'object' || !Array.isArray(nb.cells)) return { error: 'This file has no list of cells, so it is not a Jupyter notebook. Open it as text.' };
  if (nb.nbformat !== 4) return { error: `Kiln opens notebooks in format 4 (Jupyter 4 and newer). This one is format ${nb.nbformat ?? 'unknown'}.` };
  const seen = new Set();
  nb.metadata ??= {};
  nb.cells = nb.cells.filter((c) => c && typeof c === 'object').map((c) => {
    const cell = { ...c, cell_type: ['code', 'markdown', 'raw'].includes(c.cell_type) ? c.cell_type : 'raw', metadata: c.metadata ?? {}, source: joinSource(c.source) };
    // Cell ids came with nbformat 4.5; older notebooks get them, as Jupyter does when it saves one.
    if (!ID_RE.test(cell.id ?? '') || seen.has(cell.id)) cell.id = newId();
    seen.add(cell.id);
    if (cell.cell_type === 'code') { cell.outputs = Array.isArray(c.outputs) ? c.outputs : []; cell.execution_count ??= null; }
    return cell;
  });
  if ((nb.nbformat_minor ?? 0) < 5) nb.nbformat_minor = 5;
  return { nb };
}

// Jupyter's own layout: keys sorted, one space of indent, multi-line text as a list of lines, a newline at the end.
export function serializeNotebook(nb) {
  const lines = (s) => (s ? s.split(/(?<=\n)/) : []); // Jupyter writes an empty text as []
  const cells = nb.cells.map((c) => {
    const out = { ...c, source: lines(c.source) };
    if (c.cell_type === 'code') {
      out.outputs = c.outputs.map((o) => (o.output_type === 'stream' && typeof o.text === 'string' ? { ...o, text: lines(o.text) } : o));
    } else { delete out.outputs; delete out.execution_count; }
    return out;
  });
  return JSON.stringify(sortKeys({ ...nb, cells }), null, 1) + '\n';
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
}

export function newCell(type) {
  return type === 'code'
    ? { cell_type: 'code', execution_count: null, id: newId(), metadata: {}, outputs: [], source: '' }
    : { cell_type: type, id: newId(), metadata: {}, source: '' };
}

// Adds one output to a code cell. Text printed in pieces joins into one stream output, as in Jupyter.
export function addOutput(cell, output) {
  const last = cell.outputs[cell.outputs.length - 1];
  if (output.output_type === 'stream' && last?.output_type === 'stream' && last.name === output.name) {
    last.text = joinSource(last.text) + joinSource(output.text);
  } else cell.outputs.push(output);
}

// The language of the notebook's code cells, for colours. Kiln's kernel is Python.
export const notebookLanguage = (nb) => String(nb.metadata?.kernelspec?.language ?? nb.metadata?.language_info?.name ?? 'python').toLowerCase();

// eslint-disable-next-line no-control-regex
export const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml'];
// What one output shows: { kind: 'image', mime, src } | { kind: 'text' | 'error', text }. HTML and scripts are never
// run inside Kiln (the page holds the sign-in), so an HTML output shows its text/plain form.
export function outputView(o) {
  if (o.output_type === 'stream') return { kind: o.name === 'stderr' ? 'stderr' : 'text', text: stripAnsi(joinSource(o.text)) };
  if (o.output_type === 'error') return { kind: 'error', text: stripAnsi((o.traceback ?? []).join('\n') || `${o.ename}: ${o.evalue}`) };
  const data = o.data ?? {};
  const mime = IMAGES.find((m) => data[m]);
  if (mime) {
    const raw = joinSource(data[mime]);
    const src = mime === 'image/svg+xml' ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}` : `data:${mime};base64,${raw.replace(/\s+/g, '')}`;
    return { kind: 'image', mime, src };
  }
  if (data['text/plain'] !== undefined) return { kind: 'text', text: stripAnsi(joinSource(data['text/plain'])) };
  if (data['text/markdown'] !== undefined) return { kind: 'text', text: joinSource(data['text/markdown']) };
  const kinds = Object.keys(data);
  return { kind: 'text', text: kinds.length ? `(${kinds.join(', ')} output: Kiln shows only text and pictures)` : '' };
}
