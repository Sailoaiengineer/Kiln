// Groovy: // and /* */ comments, @annotations, Java-style keywords and GStrings.
import { conf } from './conf.js';

export default {
  id: 'groovy',
  conf: conf({ line: '//', block: ['/*', '*/'], quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.groovy',
    keywords: ['abstract', 'as', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default', 'do', 'else', 'enum', 'extends', 'final', 'finally', 'for', 'goto', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'native', 'new', 'package', 'private', 'protected', 'public', 'return', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'trait', 'transient', 'try', 'volatile', 'while', 'yield'],
    types: ['boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'void'],
    constants: ['true', 'false', 'null'],
    tokenizer: {
      root: [
        [/\/\*/, 'comment', '@comment'],
        [/\/\/.*$/, 'comment'],
        [/@[A-Za-z_]\w*/, 'attribute.name'],
        [/"""/, 'string', '@tdq'],
        [/'''/, 'string', '@tsq'],
        [/"/, 'string', '@dq'],
        [/'/, 'string', '@sq'],
        [/[A-Z][\w$]*/, 'type'],
        [/[A-Za-z_$][\w$]*/, { cases: { '@keywords': 'keyword', '@types': 'type', '@constants': 'constant', '@default': 'identifier' } }],
        [/0[xX][\da-fA-F_]+|\d[\d_]*(\.\d+)?([eEdDfFlL][-+]?\d*)?/, 'number'],
        [/[-+*\/%=<>!&|^~?:.]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      comment: [[/[^\/*]+/, 'comment'], [/\/\*/, 'comment', '@push'], [/\*\//, 'comment', '@pop'], [/[\/*]/, 'comment']],
      dq: [[/[^\\"$]+|\$/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
      sq: [[/[^\\']+/, 'string'], [/\\./, 'string.escape'], [/'/, 'string', '@pop']],
      tdq: [[/"""/, 'string', '@pop'], [/[^"\\]+|"|\\./, 'string']],
      tsq: [[/'''/, 'string', '@pop'], [/[^'\\]+|'|\\./, 'string']],
    },
  },
};
