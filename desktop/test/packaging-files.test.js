// The packaged app holds only what build.files lists. A module that main.js imports but the list leaves out works from the
// source folder and crashes once installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const at = (f) => new URL(`../${f}`, import.meta.url);

test('every local module the desktop app imports is in the packaged file list', () => {
  const { files } = JSON.parse(readFileSync(at('package.json'), 'utf8')).build;
  const listed = files.filter((f) => /\.c?js$/.test(f));
  assert.ok(listed.includes('main.js'));
  for (const f of listed) {
    for (const [, name] of readFileSync(at(f), 'utf8').matchAll(/(?:from|import|import\(|require\()\s*'\.\/([\w-]+\.c?js)'/g)) {
      assert.ok(files.includes(name), `${f} imports ${name}, which is not in build.files`);
    }
  }
  for (const f of readdirSync(at('.')).filter((n) => /preload\.cjs$/.test(n))) assert.ok(files.includes(f), f);
});
