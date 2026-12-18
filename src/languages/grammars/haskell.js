// Haskell: -- line comments, nested {- -} blocks, constructors as types.
import { conf } from './conf.js';

export default {
  id: 'haskell',
  conf: conf({ line: '--', block: ['{-', '-}'], quotes: ['"'] }),
  language: {
    tokenPostfix: '.haskell',
    keywords: ['case', 'class', 'data', 'default', 'deriving', 'do', 'else', 'foreign', 'if', 'import', 'in', 'infix', 'infixl', 'infixr', 'instance', 'let', 'module', 'newtype', 'of', 'then', 'type', 'where', 'forall', 'qualified', 'as', 'hiding'],
    tokenizer: {
      root: [
        [/--.*$/, 'comment'],
        [/\{-/, 'comment', '@comment'],
        [/"/, 'string', '@string'],
        [/'(\\.|[^'\\])'/, 'string'],
        [/0[xX][\da-fA-F]+|\d+(\.\d+)?([eE][-+]?\d+)?/, 'number'],
        [/[A-Z][\w']*/, 'type'],
        [/[a-z_][\w']*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
        [/[-+*\/=<>|&!$%^~.:\\@?]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      comment: [[/[^{-]+/, 'comment'], [/\{-/, 'comment', '@push'], [/-\}/, 'comment', '@pop'], [/[{-]/, 'comment']],
      string: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    },
  },
};
