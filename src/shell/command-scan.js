// Test helper: finds command registrations in source text. A command is an object literal with `id` then `title`
// (registerCommand({ id, title, ... }) and the { id, title, ... } lists), so a regex is enough and needs no parser.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REGISTRATION = /\bid:\s*'([^']+)'\s*,\s*title:([^}]*)/g;

// [{ id, keys }] for every command registration in `text`; keys is '' when the command has none.
// edit-commands.js registers through mon('id', 'Title', ...) helper calls.
const MON = /\bmon\(\s*'([^']+)'\s*,\s*'[^']*'/g;
export function scanRegistrations(text) {
  return [
    ...[...text.matchAll(REGISTRATION)].map(([, id, rest]) => ({ id, keys: /\bkeys:\s*'([^']*)'/.exec(rest)?.[1] ?? '' })),
    ...[...text.matchAll(MON)].map(([, id]) => ({ id, keys: '' })),
  ];
}

// Non-test .js files under `dir`, recursively, as absolute paths.
export function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return e.name.endsWith('.js') && !e.name.endsWith('.test.js') ? [p] : [];
  });
}

export const readAll = (paths) => paths.map((p) => readFileSync(p, 'utf8')).join('\n');
