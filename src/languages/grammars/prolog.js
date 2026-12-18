// Prolog: % comments, /* */ blocks, lowercase atoms, Capitalised variables, '.' ends a clause.
import { conf } from './conf.js';

export default {
  id: 'prolog',
  conf: conf({ line: '%', block: ['/*', '*/'], quotes: ['"'] }),
  language: {
    tokenPostfix: '.prolog',
    keywords: ['assert', 'asserta', 'assertz', 'call', 'catch', 'discontiguous', 'dynamic', 'fail', 'false', 'findall', 'forall', 'format', 'halt', 'initialization', 'is', 'mod', 'module', 'nl', 'not', 'op', 'rem', 'retract', 'throw', 'true', 'use_module', 'write'],
    tokenizer: {
      root: [
        [/%.*$/, 'comment'],
        [/\/\*/, 'comment', '@comment'],
        [/"/, 'string', '@dq'],
        [/'(\\.|[^'\\])*'/, 'string'],
        [/[A-Z_]\w*/, 'variable'],
        [/[a-z]\w*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
        [/\d+(\.\d+)?([eE][-+]?\d+)?/, 'number'],
        [/:-|-->|\?-|[-+*\/=<>\\^@#&?$~:]+/, 'operator'],
        [/\.(?=\s|$)/, 'delimiter'],
        [/[()[\]{}|,;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      comment: [[/[^*]+/, 'comment'], [/\*\//, 'comment', '@pop'], [/\*/, 'comment']],
      dq: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    },
  },
};
