// Fortran (free form): ! comments, case-insensitive keywords, .and. style operators.
import { conf } from './conf.js';

export default {
  id: 'fortran',
  conf: conf({ line: '!', quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.fortran',
    ignoreCase: true,
    keywords: ['abstract', 'allocate', 'allocatable', 'associate', 'block', 'call', 'case', 'class', 'close', 'common', 'contains', 'continue', 'cycle', 'data', 'deallocate', 'default', 'dimension', 'do', 'elemental', 'else', 'elseif', 'end', 'endif', 'enddo', 'entry', 'equivalence', 'exit', 'extends', 'format', 'function', 'goto', 'if', 'implicit', 'import', 'in', 'inout', 'intent', 'interface', 'module', 'none', 'open', 'optional', 'out', 'parameter', 'pointer', 'print', 'private', 'procedure', 'program', 'public', 'pure', 'read', 'recursive', 'result', 'return', 'save', 'select', 'stop', 'subroutine', 'target', 'then', 'type', 'use', 'where', 'while', 'write', 'forall'],
    types: ['integer', 'real', 'double', 'precision', 'complex', 'logical', 'character', 'byte', 'kind'],
    tokenizer: {
      root: [
        [/!.*$/, 'comment'],
        [/"/, 'string', '@dq'],
        [/'/, 'string', '@sq'],
        [/\.(and|or|not|eqv|neqv|eq|ne|lt|le|gt|ge|true|false)\./i, 'constant'],
        [/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@types': 'type', '@default': 'identifier' } }],
        [/(\d+(\.\d*)?|\.\d+)([dDeE][-+]?\d+)?(_\w+)?/, 'number'],
        [/\*\*|\/\/|==|\/=|<=|>=|=>|::|[-+*\/=<>&%]/, 'operator'],
        [/[()[\]{},;:]/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      dq: [[/[^"]+/, 'string'], [/"/, 'string', '@pop']],
      sq: [[/[^']+/, 'string'], [/'/, 'string', '@pop']],
    },
  },
};
