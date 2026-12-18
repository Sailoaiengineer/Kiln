// Zig: // comments (/// and //! included), @builtins, iN/uN/fN primitive types.
import { conf } from './conf.js';

export default {
  id: 'zig',
  conf: conf({ line: '//', quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.zig',
    keywords: ['align', 'allowzero', 'and', 'anytype', 'async', 'await', 'break', 'callconv', 'catch', 'comptime', 'const', 'continue', 'defer', 'else', 'enum', 'errdefer', 'error', 'export', 'extern', 'fn', 'for', 'if', 'inline', 'linksection', 'noinline', 'nosuspend', 'or', 'orelse', 'packed', 'pub', 'resume', 'return', 'struct', 'suspend', 'switch', 'test', 'threadlocal', 'try', 'union', 'unreachable', 'usingnamespace', 'var', 'volatile', 'while'],
    types: ['bool', 'void', 'noreturn', 'type', 'anyerror', 'anyopaque', 'usize', 'isize', 'comptime_int', 'comptime_float', 'c_int', 'c_uint', 'c_char', 'f16', 'f32', 'f64', 'f80', 'f128'],
    constants: ['true', 'false', 'null', 'undefined'],
    tokenizer: {
      root: [
        [/\/\/.*$/, 'comment'],
        [/@[A-Za-z_]\w*/, 'keyword'],
        [/\b[iuf]\d+\b/, 'type'],
        [/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@types': 'type', '@constants': 'constant', '@default': 'identifier' } }],
        [/0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(\.\d[\d_]*)?([eE][-+]?\d+)?/, 'number'],
        [/"/, 'string', '@string'],
        [/'(\\.|[^'\\])*'/, 'string'],
        [/[-+*\/%=<>!&|^~?:.]+/, 'operator'],
        [/[()[\]{},;]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      string: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    },
  },
};
