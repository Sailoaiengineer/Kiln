import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, GRAMMARS, languageForPath } from './registry.js';

// Monaco 0.58's language ids (vs/languages/definitions and features/json), plus Kiln's plaintext fallback.
const MONACO_IDS = 'abap aes apex azcli bat bicep c cameligo clojure coffeescript cpp csharp csp css cypher dart dockerfile ecl elixir flow9 freemarker2 fsharp go graphql handlebars hcl html ini java javascript json julia kotlin less lexon liquid lua m3 markdown mdx mips msdax mysql objective-c pascal pascaligo perl pgsql php pla postiats powerquery powershell proto pug python qsharp r razor redis redshift restructuredtext ruby rust sb scala scheme scss shell sol sparql sql st swift systemverilog tcl twig typescript typespec vb verilog wgsl xml yaml'.split(' ');

test('every Monaco language id has a row in the table', () => {
  const ids = new Set(LANGUAGES.map((l) => l.id));
  const missing = MONACO_IDS.filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test('no extension or file name maps to two languages', () => {
  const seen = new Map();
  for (const l of LANGUAGES) {
    for (const key of [...l.extensions, ...l.filenames]) {
      assert.ok(!seen.has(key), `${key} is in both ${seen.get(key)} and ${l.id}`);
      seen.set(key, l.id);
    }
  }
});

test('every custom grammar is in the table and has a tokenizer root', () => {
  const ids = new Set(LANGUAGES.map((l) => l.id));
  for (const g of GRAMMARS) {
    assert.ok(ids.has(g.id), `${g.id} has no table row`);
    assert.ok(Array.isArray(g.language.tokenizer.root), `${g.id} has no root state`);
    assert.ok(g.conf && Array.isArray(g.conf.brackets), `${g.id} has no brackets`);
  }
});

// Monarch rules: every state is an array, every @name reference resolves, every regex compiles.
test('custom grammars: states are arrays, references resolve, regexes compile', () => {
  for (const g of GRAMMARS) {
    const { tokenizer, ...props } = g.language;
    const states = Object.keys(tokenizer);
    const isStateRef = (name) => states.includes(name.slice(1));
    const isPropRef = (name) => Array.isArray(props[name.slice(1)]);
    for (const [state, rules] of Object.entries(tokenizer)) {
      assert.ok(Array.isArray(rules), `${g.id}.${state} is not an array`);
      for (const rule of rules) {
        if (rule.include) {
          assert.ok(isStateRef(rule.include), `${g.id}.${state} includes missing ${rule.include}`);
          continue;
        }
        const [matcher, action, next] = rule;
        assert.ok(matcher instanceof RegExp, `${g.id}.${state} matcher is not a regex: ${matcher}`);
        assert.doesNotThrow(() => new RegExp(matcher.source, matcher.flags), `${g.id}.${state} bad regex`);
        if (action?.cases) {
          for (const key of Object.keys(action.cases)) {
            if (key.startsWith('@') && key !== '@default') assert.ok(isPropRef(key), `${g.id}.${state} case ${key} is not a keyword list`);
          }
        }
        for (const target of [action, next]) {
          if (typeof target === 'string' && target.startsWith('@') && !['@pop', '@push'].includes(target)) {
            assert.ok(isStateRef(target), `${g.id}.${state} jumps to missing ${target}`);
          }
        }
      }
    }
  }
});

test('languageForPath: common names and extensions', () => {
  const id = (p) => languageForPath(p).id;
  assert.equal(id('main.py'), 'python');
  assert.equal(id('src/App.tsx'), 'typescript');
  assert.equal(id('lib.rs'), 'rust');
  assert.equal(id('x.R'), 'r');
  assert.equal(id('x.r'), 'r');
  assert.equal(id('build.gradle'), 'groovy');
  assert.equal(id('build.gradle.kts'), 'kotlin');
  assert.equal(id('Cargo.toml'), 'toml');
  assert.equal(id('Cargo.lock'), 'toml');
  assert.equal(id('Dockerfile'), 'dockerfile');
  assert.equal(id('deploy/Makefile'), 'makefile');
  assert.equal(id('Jenkinsfile'), 'groovy');
  assert.equal(id('a.hs'), 'haskell');
  assert.equal(id('site/index.reel'), 'reel');
  assert.equal(id('Home.REEL'), 'reel');
  assert.equal(id('b.zig'), 'zig');
  assert.equal(id('c.ex'), 'elixir');
  assert.equal(id('d.jl'), 'julia');
  assert.equal(id('e.ml'), 'ocaml');
  assert.equal(id('f.P'), 'prolog');
  assert.equal(id('f.p'), 'pascal');
  assert.equal(id('g.f90'), 'fortran');
  assert.equal(id('.bashrc'), 'shell');
  assert.equal(id('.env'), 'ini');
  assert.equal(id('.eslintrc'), 'json');
  assert.equal(id('go.mod'), 'go');
  assert.equal(id('lib/notes.xyz'), 'plaintext');
  assert.equal(id('noext'), 'plaintext');
  assert.equal(id('.hidden'), 'plaintext');
  assert.equal(id('weird.constructor'), 'plaintext');
});

test('languageForPath: icon and colour come from the family', () => {
  assert.deepEqual([languageForPath('a.sql').icon, languageForPath('a.sql').color], ['database', 'sql']);
  assert.deepEqual([languageForPath('a.json').icon, languageForPath('a.json').color], ['braces', 'json']);
  assert.deepEqual([languageForPath('a.zzz').icon, languageForPath('a.zzz').color], ['file', '']);
});

test('model files keep the highlighting of their last extension and get the model icon', () => {
  assert.equal(languageForPath('chair.model.js').id, 'javascript');
  assert.equal(languageForPath('chair.model.js').icon, 'box');
  assert.equal(languageForPath('shop/lamp.model.py').id, 'python');
  assert.equal(languageForPath('lamp.model.reel').icon, 'box');
  assert.notEqual(languageForPath('chair.js').icon, 'box');
});
