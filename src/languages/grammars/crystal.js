// Crystal: Ruby-style # comments, @ivars, :symbols, PascalCase types.
import { conf } from './conf.js';

export default {
  id: 'crystal',
  conf: conf({ line: '#', quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.crystal',
    keywords: ['abstract', 'alias', 'annotation', 'as', 'asm', 'begin', 'break', 'case', 'class', 'def', 'do', 'else', 'elsif', 'end', 'ensure', 'enum', 'extend', 'for', 'fun', 'if', 'in', 'include', 'instance_sizeof', 'is_a?', 'lib', 'macro', 'module', 'next', 'of', 'out', 'pointerof', 'private', 'protected', 'require', 'rescue', 'return', 'select', 'self', 'sizeof', 'struct', 'super', 'then', 'typeof', 'union', 'unless', 'until', 'when', 'while', 'with', 'yield'],
    constants: ['true', 'false', 'nil'],
    tokenizer: {
      root: [
        [/#.*$/, 'comment'],
        [/@@?[A-Za-z_]\w*/, 'variable'],
        [/:[A-Za-z_]\w*[?!=]?/, 'constant'],
        [/"/, 'string', '@dq'],
        [/'(\\.|[^'\\])*'/, 'string'],
        [/[A-Z]\w*/, 'type'],
        [/[a-z_]\w*[?!]?/, { cases: { '@keywords': 'keyword', '@constants': 'constant', '@default': 'identifier' } }],
        [/0[xX][\da-fA-F_]+|\d[\d_]*(\.\d+)?([eE][-+]?\d+)?/, 'number'],
        [/[-+*\/%=<>!&|^~?:.]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      dq: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    },
  },
};
