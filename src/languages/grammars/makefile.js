// Makefile: # comments, $(VAR) and ${VAR} references, targets, directives. CMake files use this too.
import { conf } from './conf.js';

export default {
  id: 'makefile',
  conf: conf({ line: '#', quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.makefile',
    keywords: ['define', 'else', 'endef', 'endif', 'export', 'ifdef', 'ifeq', 'ifndef', 'ifneq', 'include', 'override', 'sinclude', 'unexport', 'vpath'],
    tokenizer: {
      root: [
        [/#.*$/, 'comment'],
        [/\$[({]/, 'variable', '@var'],
        [/\$[@<^+?*%]|\$\$/, 'variable'],
        // A word followed by a single colon is a target. := and ::= are assignments.
        [/[\w.\/%-]+(?=\s*:(?!=))/, 'tag'],
        [/[A-Za-z_][\w-]*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
        [/"/, 'string', '@dq'],
        [/'/, 'string', '@sq'],
        [/::=|:=|\?=|\+=|!=|=|:/, 'operator'],
        [/\s+/, 'white'],
        [/[^\s$"'=:]+|./, 'identifier'],
      ],
      var: [[/\$[({]/, 'variable', '@push'], [/[)}]/, 'variable', '@pop'], [/[^$)}]+|./, 'variable']],
      dq: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
      sq: [[/[^\\']+/, 'string'], [/\\./, 'string.escape'], [/'/, 'string', '@pop']],
    },
  },
};
