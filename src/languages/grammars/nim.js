// Nim: # line comments, #[ ]# block comments, PascalCase types.
import { conf } from './conf.js';

export default {
  id: 'nim',
  conf: conf({ line: '#', block: ['#[', ']#'], quotes: ['"'] }),
  language: {
    tokenPostfix: '.nim',
    keywords: ['addr', 'and', 'as', 'asm', 'bind', 'block', 'break', 'case', 'cast', 'concept', 'const', 'continue', 'converter', 'defer', 'discard', 'distinct', 'div', 'do', 'elif', 'else', 'end', 'enum', 'except', 'export', 'finally', 'for', 'from', 'func', 'if', 'import', 'in', 'include', 'interface', 'is', 'isnot', 'iterator', 'let', 'macro', 'method', 'mixin', 'mod', 'nil', 'not', 'notin', 'object', 'of', 'or', 'out', 'proc', 'ptr', 'raise', 'ref', 'return', 'shl', 'shr', 'static', 'template', 'try', 'tuple', 'type', 'using', 'var', 'when', 'while', 'xor', 'yield'],
    types: ['int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'float', 'float32', 'float64', 'bool', 'char', 'string', 'cstring', 'seq', 'array', 'openArray', 'void', 'auto', 'pointer'],
    constants: ['true', 'false'],
    tokenizer: {
      root: [
        [/#\[/, 'comment', '@blockComment'],
        [/#.*$/, 'comment'],
        [/"""/, 'string', '@longString'],
        [/"/, 'string', '@string'],
        [/'(\\.|[^'\\])*'/, 'string'],
        [/[A-Z]\w*/, 'type'],
        [/[a-z_]\w*/, { cases: { '@keywords': 'keyword', '@types': 'type', '@constants': 'constant', '@default': 'identifier' } }],
        [/0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(\.\d[\d_]*)?([eE][-+]?\d+)?/, 'number'],
        [/[-+*\/%=<>!&|^~?:.@$\\]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      blockComment: [[/[^\]#]+/, 'comment'], [/\]#/, 'comment', '@pop'], [/[\]#]/, 'comment']],
      string: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
      longString: [[/"""/, 'string', '@pop'], [/[^"]+|"/, 'string']],
    },
  },
};
