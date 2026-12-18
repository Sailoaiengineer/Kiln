// Erlang: % comments, lowercase atoms, Capitalised variables, -attribute directives.
import { conf } from './conf.js';

export default {
  id: 'erlang',
  conf: conf({ line: '%', quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.erlang',
    keywords: ['after', 'and', 'andalso', 'band', 'begin', 'bnot', 'bor', 'bsl', 'bsr', 'bxor', 'case', 'catch', 'cond', 'div', 'end', 'fun', 'if', 'let', 'maybe', 'not', 'of', 'or', 'orelse', 'receive', 'rem', 'try', 'when', 'xor'],
    constants: ['true', 'false', 'undefined'],
    tokenizer: {
      root: [
        [/%.*$/, 'comment'],
        [/-(module|export|import|include|include_lib|define|record|spec|type|behaviou?r|compile|vsn|author|ifdef|ifndef|else|endif|undef)\b/, 'keyword'],
        [/"/, 'string', '@string'],
        [/'(\\.|[^'\\])*'/, 'string'],
        [/[A-Z_]\w*/, 'variable'],
        [/[a-z]\w*/, { cases: { '@keywords': 'keyword', '@constants': 'constant', '@default': 'identifier' } }],
        [/\d+#[\da-zA-Z]+|\d[\d_]*(\.\d+)?([eE][-+]?\d+)?/, 'number'],
        [/[-+*\/=<>!|&^~?:.]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      string: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    },
  },
};
