// Colours for VS Code's editor (src/vscode/monarch.js). The extension engine ships no language grammars (VS Code's server
// leaves out extensions that only add grammars), so the languages monaco-editor colours are lent to VS Code's editor.
// `virtual:kiln-monarch` is { [language id]: () => import(its tokenizer) }, read from monaco-editor's own list. Each
// tokenizer file is loaded with its monaco-editor import pointed at VS Code's editor API, so no second editor is loaded.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = 'virtual:kiln-monarch';
const MARK = '?kiln-vs';

// Every language a register.js names, with the file its tokenizer is in. Entries that pick a part of a file
// (`.then((m) => m.X)`, freemarker2's variants) are left out: their file has no plain conf and language.
export function parseRegister(src) {
  const out = [];
  for (const block of src.split('registerLanguage({').slice(1)) {
    const id = /\bid:\s*"([^"]+)"/.exec(block)?.[1];
    const load = /loader:\s*\(\)\s*=>\s*(?:\{\s*return\s+)?import\('\.\/([^']+)'\)(\.then)?/.exec(block);
    if (id && load && !load[2]) out.push({ id, file: load[1] });
  }
  return out;
}

// A tokenizer file, with its imports pointed at VS Code's editor API (editor.api.js) or at the same rewrite of a sibling.
export function rewriteDefinition(code, dir) {
  return code.replace(/(from\s+|import\()(['"])(\.{1,2}\/[^'"]+)\2/g, (all, pre, q, spec) => {
    if (/(^|\/)editor\/editor\.api\.js$/.test(spec)) return `${pre}${q}@codingame/monaco-vscode-editor-api${q}`;
    return `${pre}${q}${join(dir, spec).replaceAll('\\', '/')}${MARK}${q}`;
  });
}

export function definitionsDir() {
  return join(dirname(fileURLToPath(import.meta.resolve('monaco-editor'))), 'languages', 'definitions');
}

export const kilnMonarch = {
  name: 'kiln-monarch',
  resolveId(source) { if (source === ID) return '\0' + ID; },
  load(id) {
    if (id === '\0' + ID) {
      const root = definitionsDir();
      const rows = [];
      for (const name of readdirSync(root)) {
        const reg = join(root, name, 'register.js');
        if (!existsSync(reg)) continue;
        for (const { id: lang, file } of parseRegister(readFileSync(reg, 'utf8'))) {
          if (!rows.some((r) => r.lang === lang)) rows.push({ lang, path: join(root, name, file).replaceAll('\\', '/') + MARK });
        }
      }
      return `export default {\n${rows.map((r) => `  ${JSON.stringify(r.lang)}: () => import(${JSON.stringify(r.path)}),`).join('\n')}\n};\n`;
    }
    if (id.endsWith(MARK)) {
      const file = id.slice(0, -MARK.length);
      return rewriteDefinition(readFileSync(file, 'utf8'), dirname(file));
    }
  },
};
