// Reel: HTML-like tags for scroll-driven pages. Tags and quoted values with {expressions}, <!-- --> comments, and
// <script>/<style> bodies embedded as JavaScript and CSS (the way Monaco's own HTML grammar does it).
import { conf } from './conf.js';

export default {
  id: 'reel',
  conf: conf({ block: ['<!--', '-->'], quotes: ['"', "'"] }),
  language: {
    tokenPostfix: '.reel',
    tokenizer: {
      root: [
        [/<!--/, 'comment', '@comment'],
        [/(<)(script)\b/, ['delimiter', 'tag'], '@scriptTag'],
        [/(<)(style)\b/, ['delimiter', 'tag'], '@styleTag'],
        [/(<\/?)([A-Za-z][\w-]*)/, ['delimiter', 'tag'], '@tag'],
        [/\{[^{}]*\}/, 'variable'],
        [/[^<{]+|[<{]/, ''],
      ],
      tag: [
        [/\/?>/, 'delimiter', '@pop'],
        [/\s+/, 'white'],
        [/[\w:.-]+/, 'attribute.name'],
        [/=/, 'delimiter'],
        [/"/, 'string', '@dq'],
        [/'/, 'string', '@sq'],
        [/\{[^{}]*\}/, 'variable'],
      ],
      dq: [[/"/, 'string', '@pop'], [/\{[^{}"]*\}/, 'variable'], [/[^"{]+|\{/, 'string']],
      sq: [[/'/, 'string', '@pop'], [/\{[^{}']*\}/, 'variable'], [/[^'{]+|\{/, 'string']],
      comment: [[/-->/, 'comment', '@pop'], [/[^-]+|-/, 'comment']],
      scriptTag: [
        [/>/, { token: 'delimiter', next: '@scriptBody', nextEmbedded: 'text/javascript' }],
        [/"[^"]*"|'[^']*'/, 'string'],
        [/[\w:.-]+/, 'attribute.name'],
        [/=/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      scriptBody: [
        [/<\/script\s*>/, { token: '@rematch', next: '@pop', nextEmbedded: '@pop' }],
        [/[^<]+|</, ''],
      ],
      styleTag: [
        [/>/, { token: 'delimiter', next: '@styleBody', nextEmbedded: 'text/css' }],
        [/"[^"]*"|'[^']*'/, 'string'],
        [/[\w:.-]+/, 'attribute.name'],
        [/=/, 'delimiter'],
        [/\s+/, 'white'],
      ],
      styleBody: [
        [/<\/style\s*>/, { token: '@rematch', next: '@pop', nextEmbedded: '@pop' }],
        [/[^<]+|</, ''],
      ],
    },
  },
};
