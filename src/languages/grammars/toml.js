// TOML: # comments, [table] and [[array]] headers, basic, literal and multi-line strings, dates and numbers.
import { conf } from './conf.js';

export default {
  id: 'toml',
  conf: conf({ line: '#', quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.toml',
    constants: ['true', 'false'],
    tokenizer: {
      root: [
        [/#.*$/, 'comment'],
        // Headers hold no commas, so inline arrays like [1, 2] fall through to the value rules.
        [/\[\[[A-Za-z0-9_.\- "]*\]\]|\[[A-Za-z0-9_.\- "]*\]/, 'type'],
        [/"""/, 'string', '@mlBasic'],
        [/'''/, 'string', '@mlLiteral'],
        [/"/, 'string', '@basic'],
        [/'[^']*'/, 'string'],
        [/[A-Za-z0-9_-]+(?=\s*=)/, 'attribute.name'],
        [/\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})?)?/, 'number'],
        [/[+-]?(0[xX][\da-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d[\d_]*)?|inf|nan)/, 'number'],
        [/[A-Za-z_]\w*/, { cases: { '@constants': 'constant', '@default': 'identifier' } }],
        [/=/, 'operator'],
        [/[\[\]{},.]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      basic: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
      mlBasic: [[/"""/, 'string', '@pop'], [/\\./, 'string.escape'], [/[^\\"]+|"/, 'string']],
      mlLiteral: [[/'''/, 'string', '@pop'], [/[^']+|'/, 'string']],
    },
  },
};
