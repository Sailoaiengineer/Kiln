// Guesses the language of text in an unnamed tab. Pure: no DOM, no I/O.
// Reads only the first 200 lines (at most 20000 characters). Comments and string contents are blanked
// first, so a language named inside them does not count. Ids are the ones in server/modules/run/languages.js,
// plus 'html'. `sure` is true only when a wrong guess is very unlikely; a null id is never sure.

const MAX_LINES = 200;
const MAX_CHARS = 20000;
const MIN_SCORE = 3; // evidence needed for a guess that is not sure
const SURE_BONUS = 1000; // a sure match always beats evidence that is not sure

const SHEBANG = {
  python: 'python', node: 'javascript', nodejs: 'javascript', 'ts-node': 'typescript', tsx: 'typescript',
  bash: 'bash', sh: 'bash', ruby: 'ruby', perl: 'perl', php: 'php', lua: 'lua', Rscript: 'r', pwsh: 'powershell',
  swipl: 'prolog', julia: 'julia', escript: 'erlang', elixir: 'elixir', groovy: 'groovy', runghc: 'haskell',
  ocaml: 'ocaml', racket: 'racket', crystal: 'crystal', dart: 'dart',
};

// Rules: [id, pattern, weight, sure]. Patterns run on the code view (comments and strings blanked), with ^ and $ per line.
const RULES = [
  // Python
  ['python', /^\s*(async\s+)?def [A-Za-z_]\w*\s*\([^\n]*\)\s*(->[^\n:)]*)?:[ \t]*$/m, 6, true],
  ['python', /^\s*from [\w.]+ import [\w*(]/m, 6, true],
  ['python', /^\s*import (os|sys|re|json|math|random|time|numpy|pandas)\b(\s+as\s+\w+)?[ \t]*$/m, 6, true],
  ['python', /^\s*if __name__\s*==/m, 6, true],
  ['python', /^\s*[A-Za-z_]\w*[ \t]*=[ \t]*(int\(|float\(|str\()?input\([^;\n]*\)[ \t]*$/m, 6, true],
  ['python', /^\s*(for \w[\w, ]* in [^\n]+|while [^\n]+|if [^\n]+|elif [^\n]+):[ \t]*[^\s:{][^\n{}]*$/m, 6, true],
  ['python', /^\s*import [A-Za-z_]\w*(\s*,\s*\w+)*[ \t]*;/m, 6, true],
  ['python', /^\s*(elif\b|else:|try:|except\b[^\n]*:|finally:|with [^\n]*:[ \t]*$|for [\w, ]+ in [^\n]*:[ \t]*$|while [^\n]*:[ \t]*$|class \w+(\([^)\n]*\))?:[ \t]*$)/m, 5, true],
  ['python', /^\s*print\([^\n]*\)[ \t]*$/m, 3, true],
  ['python', /^\s*print\([^\n]*\);[ \t]*$/m, 3],
  ['python', /^\s*print ["'\w][^\n]*$/m, 3],
  ['python', /^\s*[A-Za-z_]\w*[ \t]+=[ \t]+[^=;\n]+$/m, 3],
  ['python', /\bself\.\w/, 2],
  ['python', /__init__|\blambda\b/, 2],
  ['python', /\b(True|False|None)\b/, 1],
  // Ruby
  ['ruby', /^\s*puts\b/m, 6, true],
  ['ruby', /\bdo\s*\|[^|\n]*\|/, 6, true],
  ['ruby', /^\s*attr_(accessor|reader|writer)\b/m, 6, true],
  ['ruby', /^=begin\b/m, 6, true],
  ['ruby', /^\s*require\s+""/m, 4],
  ['ruby', /^\s*def \w+[?!]?( ?\([^)\n]*\))?[ \t]*$/m, 3],
  ['ruby', /^\s*(unless|elsif)\b/m, 3],
  ['ruby', /^\s*end[ \t]*$/m, 1],
  ['ruby', /@\w+/, 1],
  ['ruby', /\bnil\b/, 1],
  // Lua
  ['lua', /^\s*local function\b/m, 6, true],
  ['lua', /^\s*local\s+\w+(\s*,\s*\w+)*[ \t]+=[ \t]/m, 6, true],
  ['lua', /^\s*function\s+[\w.:]+\s*\([^)\n]*\)[ \t]*$/m, 6, true],
  ['lua', /^\s*for\s+\w+\s*=\s*[^,\n]+,[^\n]*\sdo[ \t]*$/m, 6, true],
  ['lua', /\S \.\. \S/, 6, true],
  ['lua', /^\s*(if|elseif)\b[^[;\n]*\bthen[ \t]*$/m, 6, true],
  ['lua', /\bipairs\(|\bpairs\(/, 6, true],
  ['lua', /^\s*local \w+(\s*,\s*\w+)*\s*=/m, 3],
  ['lua', /~=/, 3],
  // Perl
  ['perl', /^\s*use (strict|warnings)\b/m, 6, true],
  ['perl', /^\s*my [$@%]\w+/m, 6, true],
  ['perl', /^\s*sub \w+\s*\{/m, 6, true],
  ['perl', /\$_\b/, 2],
  ['perl', /=~/, 2],
  ['perl', /\$\w+\s*=/, 1],
  ['perl', /\bforeach\b/, 1],
  // PHP
  ['php', /\$this->/, 6, true],
  ['php', /^\s*use\s+\w+(\\\w+)+\s*;/m, 6, true],
  ['php', /^\s*namespace\s+\w+(\\\w+)*\s*;/m, 4],
  ['php', /\bfunction\s+\w+\s*\(\s*\$/, 4],
  ['php', /\bforeach\s*\(\s*\$/, 4],
  ['php', /\$\w+\s*=[^=]/, 2],
  ['php', /\becho\s/, 2],
  ['php', /===/, 2],
  ['php', /->\w+\s*\(/, 1],
  // Bash
  ['bash', /^\s*(fi|esac|done)[ \t]*(;[ \t]*)?$/m, 6, true],
  ['bash', /^\s*(if|elif|while|until|for)\b[^\n]*;[ \t]*(then|do)[ \t]*$/m, 6, true],
  ['bash', /^\s*export [A-Za-z_]\w*=/m, 6, true],
  ['bash', /^\s*(ls|cd|cp|mv|rm|mkdir|touch|chmod|sudo|apt|apt-get|git|npm|pip3?|grep|cat|clear|tar|ssh|make|head|tail|wc|sort|source)[ \t]+(-{1,2}[A-Za-z]|[~/.$]|\w+\/)/m, 6, true],
  ['bash', /^\s*(pip3?|npm|yarn|apt|apt-get|brew|git|sudo|docker)[ \t]+(install|update|upgrade|clone|init|add|commit|push|pull|status|run|build|test|start|remove|get)\b/m, 6, true],
  ['bash', /^\s*echo[ \t]+[A-Za-z_][\w.-]*([ \t]+[A-Za-z_][\w.-]*)*[ \t]*$/m, 6, true],
  ['bash', /^\s*(chmod|mkdir|sudo|apt-get|apt|curl|wget|alias|unset|source)[ \t][^\n(]*$/m, 6, true],
  ['bash', /^\s*python3?\s+-[cm]\s/m, 6, true],
  ['bash', />\s*\/dev\/null/, 6, true],
  ['bash', /^\s*echo([ \t][^\n(]*)?$/m, 4],
  ['bash', /\$\{\w+/, 3],
  ['bash', /\$\(/, 3],
  ['bash', /^\s*\w+\(\)\s*\{/m, 3],
  ['bash', /\|\s*(grep|awk|sed|xargs|sort|wc)\b/, 3],
  ['bash', /\$[A-Z_]{2,}\b/, 2],
  // Go
  ['go', /^\s*package main[ \t]*$/m, 6, true],
  ['go', /\bfmt\.\w+\(/, 6, true],
  ['go', /^\s*import \(/m, 6, true],
  ['go', /^\s*go func\b/m, 6, true],
  ['go', /\bdefer\s+\w/, 2],
  ['go', /:=/, 2],
  ['go', /\binterface\s*\{\s*\}/, 4],
  ['go', /^\s*package [a-z]\w*[ \t]*$/m, 3],
  ['go', /^\s*func\s+(\([^)\n]*\)\s*)?\w+\s*\([^):\n]*\)[^\n{]*\{/m, 3],
  // Rust
  ['rust', /^\s*fn\s+\w+ ?(<[^>\n]*>)? ?\(/m, 6, true],
  ['rust', /^\s*pub\s+fn\s+\w+[^\n{]*->/m, 6, true],
  ['rust', /\b(println|print|eprintln|format|vec|assert|assert_eq|panic|write|writeln|matches)!\s*[([{]/, 6, true],
  ['rust', /\blet mut\s+\w/, 6, true],
  ['rust', /\buse std::/, 6, true],
  ['rust', /\.unwrap\(\)/, 3, true],
  ['rust', /\bimpl\b[^\n]*\{/, 3],
  ['rust', /&mut\s/, 2],
  ['rust', /\bSome\(/, 2],
  // C and C++
  ['c', /^\s*#\s*include\s*<[\w/]+\.h>/m, 6, true],
  ['c', /^\s*#\s*include\s*"[\w/]+\.h"/m, 6, true],
  ['cpp', /^\s*#\s*include\s*<(iostream|vector|string|map|set|memory|algorithm|sstream|fstream|functional|utility|thread|mutex|unordered_map|array|optional|chrono|regex|tuple|queue|stack|list|deque|numeric|iomanip|cassert|cstdio|cstdlib|cmath|cstring|stdexcept|atomic|future|random|limits|bitset)>/m, 8, true],
  ['cpp', /\bstd::/, 8, true],
  ['cpp', /\busing namespace\b/, 8, true],
  ['cpp', /\b(cout|cin|cerr)\s*(<<|>>)/, 8, true],
  ['cpp', /\btemplate\s*</, 8, true],
  ['cpp', /\bnullptr\b/, 6, true],
  ['cpp', /^\s*(public|private|protected)\s*:[ \t]*$/m, 8, true],
  ['cpp', /\bclass\s+\w+\s*(:\s*(public|private|protected)\s+\w+\s*)?\{/, 3],
  ['cpp', /::/, 1],
  ['c', /^\s*#\s*define\b/m, 2],
  ['c', /\bprintf\s*\(/, 3],
  ['c', /\bscanf\s*\(/, 3],
  ['c', /\bmalloc\s*\(|\bfree\s*\(/, 3],
  ['c', /\bint\s+main\s*\(/, 3],
  ['c', /\bNULL\b/, 2],
  ['c', /\bsizeof\s*\(/, 2],
  ['c', /\bchar\s*\*/, 2],
  ['c', /\btypedef\s+struct\b/, 5],
  ['c', /^\s*(static\s+)?(int|void|char|float|double|long|unsigned|size_t|bool)\s+\*?\w+\s*\(/m, 2],
  // C#
  ['csharp', /^\s*using\s+System(\.\w+)*\s*;/m, 8, true],
  ['csharp', /\bConsole\.(Write|WriteLine|ReadLine|Read)\b/, 8, true],
  ['csharp', /\bstatic\s+(async\s+)?(void|int|Task)\s+Main\s*\(/, 8, true],
  ['csharp', /\bget;\s*(private\s+)?set;/, 8, true],
  ['csharp', /^\s*namespace\s+[\w.]+\s*(\{|;|$)/m, 3],
  ['csharp', /\bvar\s+\w+\s*=\s*new\b/, 2],
  ['csharp', /\bstring\s+\w+\s*=/, 2],
  // Java
  ['java', /\bpublic\s+static\s+void\s+main\s*\(\s*String/, 8, true],
  ['java', /^\s*package\s+[\w.]+\s*;/m, 6, true],
  ['java', /^\s*import\s+\w+(\.[\w*]+)+\s*;/m, 6, true],
  ['java', /\bSystem\.(out|err)\.print/, 6, true],
  ['java', /^\s*import java\./m, 3],
  ['java', /\bString\[\]\s+\w+/, 3],
  ['java', /@Override\b/, 4],
  ['java', /^\s*(public\s+)?(final\s+)?class\s+\w+/m, 2],
  // Kotlin
  ['kotlin', /^\s*fun\s+(<[^>\n]*>\s*)?\w+\s*\(/m, 6, true],
  ['kotlin', /\bdata class\b|\bcompanion object\b|\blateinit\b/, 6, true],
  ['kotlin', /^\s*(val|var)\s+\w+\s*(:\s*\w+\s*)?=/m, 2],
  ['kotlin', /\bprintln\(/, 1],
  // Swift
  ['swift', /^\s*import\s+(Foundation|UIKit|SwiftUI|AppKit|Cocoa)\b/m, 8, true],
  ['swift', /^\s*func\s+\w+ ?(<[^>\n]*>)? ?\([^)\n]*\b\w+\s*:\s*\w/m, 6, true],
  ['swift', /\bguard\s+let\b/, 6, true],
  ['swift', /^\s*(let|var)\s+\w+\s*:\s*(Int|String|Double|Bool|Float|\[)/m, 3],
  ['swift', /\bfunc\s+\w+/, 2],
  // Dart
  ['dart', /\bFuture<|\bStream<|\bBuildContext\b/, 6, true],
  ['dart', /\bfinal\s+\w+\s*=/, 2],
  ['dart', /\bvoid main\s*\(\s*\)\s*(async\s*)?\{/, 2],
  // TypeScript
  ['typescript', /^\s*(export\s+)?interface\s+\w+(\s+extends\s[^{\n]*)?\{/m, 6, true],
  ['typescript', /\b\w+\??\s*:\s*(string|number|boolean|void|any|unknown|never|bigint)\b(\[\])?\s*[,)=;{}\]\n]/, 8, true],
  ['typescript', /\bas\s+(const|string|number|any|unknown)\b/, 6, true],
  ['typescript', /\b(private|public|protected|readonly)\s+\w+\s*\??:\s*\w/, 6, true],
  ['typescript', /^\s*(export\s+)?type\s+\w+(<[^>\n]*>)?\s*=\s*[^\n;]*\b(string|number|boolean)\b/m, 4],
  ['typescript', /\benum\s+\w+\s*\{/, 3],
  ['typescript', /\bimplements\s+\w+/, 3],
  // JavaScript
  ['javascript', /\bconsole\.(log|error|warn|info)\s*\(/, 6, true],
  ['javascript', /\bmodule\.exports\b|\bdocument\.(getElementById|querySelector|addEventListener|createElement)\b|\bwindow\.\w/, 6, true],
  ['javascript', /\b(const|let|var)\s+\w+\s*=\s*require\s*\(/, 6, true],
  ['javascript', /^\s*(async )?function ?\*? ?\w* ?\((\s*\w+\s*(,\s*\w+\s*)*)?\)\s*\{/m, 6, true],
  ['javascript', /\brequire\s*\(/, 3],
  ['javascript', /\b(const|let)\s+\w+\s*=/, 2],
  ['javascript', /\bvar\s+\w+\s*=/, 1],
  ['javascript', /===|!==/, 2],
  ['javascript', /=>/, 2],
  ['javascript', /\bundefined\b/, 3],
  ['javascript', /\basync\b|\bawait\b/, 2],
  ['javascript', /\bthis\.\w/, 1],
  // Haskell
  ['haskell', /^\s*module\s+[\w.]+\s+where\b/m, 8, true],
  ['haskell', /\bputStrLn\b/, 8, true],
  ['haskell', /^\s*main\s*::/m, 6, true],
  ['haskell', /^\s*import\s+(qualified\s+)?[A-Z][\w.]*/m, 2],
  // Elixir
  ['elixir', /^\s*defmodule\s+[\w.]+\s+do\b/m, 8, true],
  ['elixir', /\bIO\.(puts|inspect)\b/, 8, true],
  ['elixir', /^\s*defp?\s+\w+.*\sdo[ \t]*$/m, 4],
  ['elixir', /\|>/, 2],
  // Erlang
  ['erlang', /^\s*-module\(\w+\)\./m, 8, true],
  ['erlang', /^\s*-export\(\[/m, 8, true],
  ['erlang', /\bio:(format|fwrite)\(/, 8, true],
  ['erlang', /->\s*$/m, 1],
  // Julia
  ['julia', /@(printf|show|time|assert|sprintf|info|warn)\b/, 6, true],
  ['julia', /^\s*using\s+\w+[ \t]*$/m, 3],
  ['julia', /^\s*function\s+\w+\([^)\n]*\)[ \t]*$/m, 2],
  ['julia', /::(Int|Float64|String|Any)\b/, 3],
  ['julia', /\bnothing\b/, 2],
  // Zig
  ['zig', /@import\(/, 8, true],
  ['zig', /\bstd\.debug\.print\b/, 8, true],
  ['zig', /\)\s*!\w/, 8, true],
  ['zig', /^\s*pub\s+fn\b/m, 3],
  // Nim
  ['nim', /^\s*proc\s+\w+\*? ?(\[[^\]\n]*\])? ?\(/m, 10, true],
  ['nim', /^\s*(let|var|const)\s+\w+\*?\s*:\s*\w+\s*=/m, 2],
  ['nim', /\becho\s/, 1],
  // Crystal
  ['crystal', /^\s*def\s+\w+[?!]? ?(\([^)\n]*\))? ?:\s*[A-Z]\w*[ \t]*$/m, 6, true],
  ['crystal', /\b(Int32|Int64|UInt8|Float64)\b/, 2],
  // Fortran (case-insensitive rules use the i flag)
  ['fortran', /^\s*program\s+\w+/mi, 8, true],
  ['fortran', /^\s*end\s+(program|subroutine|function|module)\b/mi, 8, true],
  ['fortran', /\bimplicit\s+none\b/i, 8, true],
  ['fortran', /^\s*print\s*\*\s*,/mi, 8, true],
  ['fortran', /^\s*write\s*\(\s*\*/mi, 8, true],
  // PowerShell
  ['powershell', /\bwrite-(host|output|warning|error)\b/i, 8, true],
  ['powershell', /\$\w+\s*=\s*get-\w+/i, 8, true],
  ['powershell', /\bget-(childitem|content|item|process|date|command)\b/i, 6, true],
  ['powershell', /^\s*param\s*\(/mi, 3],
  ['powershell', /\s-(eq|ne|lt|gt|le|ge|like|match)\s/i, 3],
  // Lisp family
  ['clojure', /\(defn-?\s/, 8, true],
  ['clojure', /\(ns\s+[\w.-]+/, 6, true],
  ['clojure', /\(println\s/, 2],
  ['racket', /\(displayln\s/, 6, true],
  ['racket', /\(require\s+racket/, 8, true],
  ['racket', /\(define\s/, 2],
  // Prolog
  ['prolog', /^\s*:-\s/m, 8, true],
  ['prolog', /^\s*[a-z]\w*\([^\n]*\)\s*:-/m, 8, true],
  // OCaml and F#
  ['ocaml', /;;[ \t]*$/m, 8, true],
  ['ocaml', /\bPrintf\.printf\b|\bprint_(endline|string|int)\b/, 8, true],
  ['ocaml', /^\s*let\s*\(\)\s*=/m, 6, true],
  ['ocaml', /\blet\s+rec\b/, 2],
  ['ocaml', /^\s*let\s+\w+[^\n=]*=[^\n]*\bin[ \t]*$/m, 4],
  ['ocaml', /\bfun\s+\w+\s*->/, 2],
  ['ocaml', /^\s*let\s+\w+\s*=/m, 1],
  ['fsharp', /\bprintfn\b/, 8, true],
  ['fsharp', /^\s*open\s+System\b/m, 8, true],
  ['fsharp', /\|>/, 3],
  ['fsharp', /^\s*let\s+\w+\s*=/m, 1],
  // Groovy
  ['groovy', /^\s*def\s+\w+\s*=/m, 4],
  ['groovy', /\bprintln\s+""/, 4],
  ['groovy', /^\s*def\s+\w+\s*\(/m, 3],
  // R
  ['r', /<-\s*function\s*\(/, 8, true],
  ['r', /^\s*[A-Za-z.][\w.]*\s*<-\s*\S/m, 6, true],
  ['r', /\bdata\.frame\(|\bggplot\(|\bsetwd\(|\bread\.csv\(/, 6, true],
  ['r', /^\s*library\s*\(/m, 6, true],
  ['r', /\bc\(\s*\d/, 2],
  ['r', /\b(TRUE|FALSE)\b/, 2],
  // SQL
  ['sql', /^\s*(SELECT\s+(\*|[^\n]*\bFROM\b)|INSERT\s+INTO\s+\w|CREATE\s+(TABLE|INDEX|VIEW)\s+\w|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\s+\w|DROP\s+TABLE\s+\w|ALTER\s+TABLE\s+\w|PRAGMA\s+\w)/m, 8, true],
  ['sql', /^\s*(select|insert\s+into|create\s+table|update\s+\w+\s+set|delete\s+from|drop\s+table)\b[^\n]*;[ \t]*$/m, 5, true],
  ['sql', /\bFROM\s+\w+\b/, 2],
  ['sql', /\bWHERE\b|\bJOIN\b|\bVALUES\s*\(/, 2],
  // HTML (the raw checks run on the start of the text, see htmlRaw)
  ['html', /<\/script\s*>|<\/body\s*>|<\/html\s*>/, 8, true],
  ['html', /^\s*<(h[1-6]|p|div|span|li|ul|ol|a|button|section|article|header|footer|nav|main|strong|em|b|i|label|td|tr|table|title|form)(\s[^>\n]*)?>[^\n]*<\/\1>[ \t]*$/m, 8, true],
  ['html', /<\/(div|span|p|li|ul|ol|a|script|style|h[1-6]|body|head|title|section|button|table|tr|td)\s*>/, 4],
  ['html', /<(div|span|script|style|body|head|section|button|table)[\s>]/, 2],
];

const RAW_RULES = [
  ['html', /^\s*<!doctype\s+html\b/i, 10, true],
  ['html', /^\s*<html\b/i, 10, true],
  ['php', /^\s*<\?php\b/, 10, true],
  ['dart', /^\s*import\s+['"](dart|package):/m, 10, true],
  ['racket', /^\s*#lang\s/m, 10, true],
];

const DIRECTIVE = /^#\s*(include\s*[<"]|define\b|ifdef\b|ifndef\b|endif\b|pragma\b|undef\b)/;

// The first MAX_LINES lines, at most MAX_CHARS characters, with \r\n made into \n.
function head(text) {
  const limit = Math.min(text.length, MAX_CHARS);
  let end = 0;
  for (let lines = 0; lines < MAX_LINES; lines++) {
    const nl = text.indexOf('\n', end);
    if (nl === -1 || nl >= limit) {
      end = limit;
      break;
    }
    end = nl + 1;
  }
  return text.slice(0, Math.min(end, limit)).replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
}

const newlines = (s) => s.split('\n').length - 1;

// The text with comments removed and string contents blanked (quotes kept, so `print("x")` still shows
// its parentheses). Line breaks are kept so ^ and $ still mean line starts and ends.
export function codeView(s) {
  let out = '';
  let i = 0;
  let lineStart = true; // only spaces so far on this line
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '\n') {
      out += '\n';
      lineStart = true;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t') {
      out += c;
      i++;
      continue;
    }
    if (c === '#') {
      let eol = s.indexOf('\n', i);
      if (eol === -1) eol = n;
      if (lineStart && DIRECTIVE.test(s.slice(i, eol))) out += s.slice(i, eol);
      i = eol;
    } else if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      const stop = end === -1 ? n : end + 3;
      out += '\n'.repeat(newlines(s.slice(i, stop)));
      i = stop;
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += '\n'.repeat(newlines(s.slice(i, stop)));
      i = stop;
    } else if ((c === '/' && s[i + 1] === '/') || (c === '-' && s[i + 1] === '-' && (s[i + 2] === ' ' || s[i + 2] === '\n' || s[i + 2] === undefined))) {
      const eol = s.indexOf('\n', i);
      i = eol === -1 ? n : eol;
    } else if (c === '%' && lineStart && (s[i + 1] === ' ' || s[i + 1] === '%')) {
      const eol = s.indexOf('\n', i);
      i = eol === -1 ? n : eol;
    } else if (c === '"' || c === "'") {
      if (s.startsWith(c + c + c, i)) {
        const end = s.indexOf(c + c + c, i + 3);
        const stop = end === -1 ? n : end + 3;
        out += c + c + '\n'.repeat(newlines(s.slice(i, stop)));
        i = stop;
      } else {
        let j = i + 1;
        while (j < n && s[j] !== c && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1;
        out += c + c;
        i = s[j] === c ? j + 1 : j;
      }
    } else if (c === '`') {
      const end = s.indexOf('`', i + 1);
      const stop = end === -1 ? n : end + 1;
      out += '``' + '\n'.repeat(newlines(s.slice(i, stop)));
      i = stop;
    } else {
      out += c;
      i++;
    }
    lineStart = false;
  }
  return out;
}

// The id a shebang line names, or null.
function shebangId(line) {
  const words = line.slice(2).trim().split(/\s+/);
  let name = words[0].split('/').pop();
  if (name === 'env') name = words.slice(1).find((w) => !w.startsWith('-')) ?? '';
  return SHEBANG[name.replace(/[\d.]+$/, '')] ?? null;
}

export function guessLanguage(text) {
  if (typeof text !== 'string') return { id: null, sure: false };
  const h = head(text);
  if (h.trim() === '') return { id: null, sure: false };
  const first = h.trimStart();
  if (first.startsWith('#!')) {
    const nl = first.indexOf('\n');
    const id = shebangId(nl === -1 ? first : first.slice(0, nl));
    if (id) return { id, sure: true };
  }
  const scores = new Map(); // id -> { score, sure }
  const add = (id, weight, sure) => {
    const s = scores.get(id) ?? { score: 0, sure: false };
    s.score += weight;
    s.sure ||= sure;
    scores.set(id, s);
  };
  for (const [id, re, weight, sure] of RAW_RULES) if (re.test(h)) add(id, weight, !!sure);
  const code = codeView(first);
  for (const [id, re, weight, sure] of RULES) if (re.test(code)) add(id, weight, !!sure);

  let best = null;
  let bestRank = -1;
  for (const [id, { score, sure }] of scores) {
    const rank = (sure ? SURE_BONUS : 0) + score;
    if (rank > bestRank) {
      best = { id, score, sure };
      bestRank = rank;
    }
  }
  if (!best) return { id: null, sure: false };
  if (best.sure) return { id: best.id, sure: true };
  if (best.score >= MIN_SCORE) return { id: best.id, sure: false };
  return { id: null, sure: false };
}
