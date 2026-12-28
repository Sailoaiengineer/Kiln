// Format Document: a formatter from the language's toolchain image formats the text a member sends. The sandbox gets no
// files: the text goes in on stdin and the formatted text comes back on stdout, so nothing is written where code can read it.
// Formatting does not write the project, so any member may use it.
import { extname } from 'node:path';
import { requireRole } from '../../lib/access.js';
import { HttpError, str } from '../../lib/http.js';
import { LANGUAGES } from './languages.js';

const MAX_TEXT = 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MINUTE = 60_000;

// Formatters that read stdin and write stdout. Each runs in its language's run image, so pull-images.sh covers them.
const CMDS = {
  go: ['gofmt'],
  dart: ['dart', 'format', '--output=show', '--summary=none'],
  swift: ['swift', 'format'],
  elixir: ['elixir', '-e', 'IO.write([Code.format_string!(IO.read(:stdio, :eof)), "\\n"])'],
  zig: ['zig', 'fmt', '--stdin'],
  crystal: ['crystal', 'tool', 'format', '-'],
  nim: ['nimpretty', '--stdin'],
};
export const FORMATTERS = Object.fromEntries(Object.entries(CMDS).map(([id, cmd]) => {
  const { image, extensions } = LANGUAGES.find((l) => l.id === id);
  return [id, { image, extensions, cmd }];
}));

// Same rule as languages.js isProjectPath: relative, no empty, '.' or '..' segments.
const isProjectPath = (p) =>
  p !== '' && !p.startsWith('/') && !p.startsWith('-') && !p.includes('\0') && !p.split('/').some((s) => s === '' || s === '..');

// Trust boundary: a known formatter, a project path with that formatter's extension, and text of at most 1 MB.
export function checkFormatRequest(body) {
  const language = str(body.language, 'language', { max: 40 });
  const formatter = Object.hasOwn(FORMATTERS, language) ? FORMATTERS[language] : null;
  if (!formatter) throw new HttpError(400, `${language} has no formatter`);
  const path = str(body.path, 'path', { max: 500 });
  if (!isProjectPath(path) || !formatter.extensions.includes(extname(path).toLowerCase())) {
    throw new HttpError(400, `${path} is not a ${language} file`);
  }
  if (typeof body.text !== 'string' || body.text.length > MAX_TEXT) throw new HttpError(400, 'text must be a string of at most 1 MB');
  return { formatter, text: body.text };
}

// POST /api/projects/:id/format { language, path, text } -> { text }. The image must be pulled (docker driver only;
// the process driver runs the host's own tools, as runs do).
export function initFormat(ctx, sandbox, limits) {
  ctx.router.post('/api/projects/:id/format', async ({ params, body, user }) => {
    requireRole(ctx.db, params.id, user.id);
    const { formatter, text } = checkFormatRequest(body);
    const status = await sandbox.imageStatus?.();
    if (status && (status.daemonError || !status.present.has(formatter.image))) {
      throw new HttpError(400, `Formatting is not available here: image ${formatter.image} is not pulled`);
    }
    let out = '';
    const handle = sandbox.run({
      files: {}, steps: [{ label: 'format', cmd: formatter.cmd, timeoutMs: TIMEOUT_MS }], limits, image: formatter.image, env: {},
      onOutput: (stream, data) => { if (stream === 'stdout') out += data; },
    });
    handle.write(text);
    handle.closeStdin();
    const r = await handle.done;
    if (r.timedOut) throw new HttpError(504, 'Formatting took too long');
    if (r.outputTruncated) throw new HttpError(413, 'The file is too large to format');
    if (r.code !== 0) throw new HttpError(422, 'Could not format: the file has syntax errors');
    return { text: out };
  }, { limit: { windowMs: MINUTE, max: 60, key: 'user' } });
}
