// OCaml: nested (* *) comments, 'a type variables, constructors as types.
import { conf } from './conf.js';

export default {
  id: 'ocaml',
  conf: conf({ block: ['(*', '*)'], quotes: ['"'] }),
  language: {
    tokenPostfix: '.ocaml',
    keywords: ['and', 'as', 'assert', 'begin', 'class', 'constraint', 'do', 'done', 'downto', 'else', 'end', 'exception', 'external', 'for', 'fun', 'function', 'functor', 'if', 'in', 'include', 'inherit', 'initializer', 'lazy', 'let', 'match', 'method', 'module', 'mutable', 'new', 'object', 'of', 'open', 'or', 'private', 'rec', 'sig', 'struct', 'then', 'to', 'try', 'type', 'val', 'virtual', 'when', 'while', 'with', 'mod', 'land', 'lor', 'lxor', 'lsl', 'lsr', 'asr'],
    types: ['int', 'float', 'string', 'bool', 'char', 'unit', 'list', 'option', 'array', 'ref', 'exn', 'bytes', 'int32', 'int64'],
    constants: ['true', 'false'],
    tokenizer: {
      root: [
        [/\(\*/, 'comment', '@comment'],
        [/"/, 'string', '@string'],
        [/'(\\.|[^'\\])'/, 'string'],
        [/'[a-z_]\w*/, 'type'],
        [/[A-Z][\w']*/, 'type'],
        [/[a-z_][\w']*/, { cases: { '@keywords': 'keyword', '@types': 'type', '@constants': 'constant', '@default': 'identifier' } }],
        [/0[xX][\da-fA-F_]+|\d[\d_]*(\.\d*)?([eE][-+]?\d+)?/, 'number'],
        [/[-+*\/%=<>!&|^~?:.@$]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      comment: [[/[^(*]+/, 'comment'], [/\(\*/, 'comment', '@push'], [/\*\)/, 'comment', '@pop'], [/[(*]/, 'comment']],
      string: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    },
  },
};
