// Every language Kiln knows: Monaco id, display name, file matches. Pure data plus lookup, so node:test can import it.
// Ids are Monaco's; the custom ones (haskell, zig, ...) get a grammar in ./grammars and are registered by registerLanguages.
import haskell from './grammars/haskell.js';
import zig from './grammars/zig.js';
import nim from './grammars/nim.js';
import ocaml from './grammars/ocaml.js';
import erlang from './grammars/erlang.js';
import fortran from './grammars/fortran.js';
import crystal from './grammars/crystal.js';
import groovy from './grammars/groovy.js';
import prolog from './grammars/prolog.js';
import toml from './grammars/toml.js';
import makefile from './grammars/makefile.js';
import reel from './grammars/reel.js';

// Icon and colour class per family (the `fi` classes in style.css). A family groups languages that share a look.
const FAMILY = {
  ts: ['file-code', 'ts'], py: ['file-code', 'py'], rs: ['file-code', 'rs'], go: ['file-code', 'go'], c: ['file-code', 'c'],
  jvm: ['file-code', 'jvm'], dotnet: ['file-code', 'dotnet'], rb: ['file-code', 'rb'], php: ['file-code', 'php'],
  sh: ['square-terminal', 'sh'], sql: ['database', 'sql'], css: ['file-code', 'css'], html: ['file-code', 'html'],
  json: ['braces', 'json'], md: ['file-text', 'md'], cfg: ['settings', 'cfg'], build: ['settings', 'build'],
  fp: ['file-code', 'fp'], tpl: ['file-code', 'tpl'], code: ['file-code', ''],
};

// Extensions are lower case, except where a case-sensitive pair matters (.P Prolog, .p Pascal).
const ROWS = [
  { id: 'abap', name: 'ABAP', family: 'code', extensions: ['.abap'] },
  { id: 'apex', name: 'Apex', family: 'dotnet', extensions: ['.cls'] },
  { id: 'azcli', name: 'Azure CLI', family: 'sh', extensions: ['.azcli'] },
  { id: 'bat', name: 'Batch', family: 'sh', extensions: ['.bat', '.cmd'] },
  { id: 'bicep', name: 'Bicep', family: 'cfg', extensions: ['.bicep'] },
  { id: 'cameligo', name: 'CameLIGO', family: 'fp', extensions: ['.mligo'] },
  { id: 'clojure', name: 'Clojure', family: 'fp', extensions: ['.clj', '.cljs', '.cljc', '.edn'] },
  { id: 'coffeescript', name: 'CoffeeScript', family: 'ts', extensions: ['.coffee', '.litcoffee'] },
  { id: 'c', name: 'C', family: 'c', extensions: ['.c', '.h'] },
  { id: 'cpp', name: 'C++', family: 'c', extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'] },
  { id: 'csharp', name: 'C#', family: 'dotnet', extensions: ['.cs', '.csx', '.cake'] },
  { id: 'csp', name: 'CSP', family: 'code', extensions: ['.csp'] },
  { id: 'css', name: 'CSS', family: 'css', extensions: ['.css'] },
  { id: 'cypher', name: 'Cypher', family: 'sql', extensions: ['.cypher', '.cyp'] },
  { id: 'dart', name: 'Dart', family: 'ts', extensions: ['.dart'] },
  { id: 'dockerfile', name: 'Dockerfile', family: 'build', extensions: ['.dockerfile'], filenames: ['Dockerfile'] },
  { id: 'ecl', name: 'ECL', family: 'code', extensions: ['.ecl'] },
  { id: 'elixir', name: 'Elixir', family: 'fp', extensions: ['.ex', '.exs'] },
  { id: 'flow9', name: 'Flow9', family: 'code', extensions: ['.flow'] },
  { id: 'freemarker2', name: 'FreeMarker', family: 'tpl', extensions: ['.ftl', '.ftlh', '.ftlx'] },
  { id: 'fsharp', name: 'F#', family: 'dotnet', extensions: ['.fs', '.fsi', '.fsx', '.fsscript'] },
  { id: 'go', name: 'Go', family: 'go', extensions: ['.go'], filenames: ['go.mod', 'go.sum'] },
  { id: 'graphql', name: 'GraphQL', family: 'tpl', extensions: ['.graphql', '.gql'] },
  { id: 'handlebars', name: 'Handlebars', family: 'tpl', extensions: ['.handlebars', '.hbs'] },
  { id: 'hcl', name: 'HCL / Terraform', family: 'cfg', extensions: ['.tf', '.tfvars', '.hcl'] },
  { id: 'html', name: 'HTML', family: 'html', extensions: ['.html', '.htm', '.shtml', '.xhtml', '.jsp', '.asp', '.aspx', '.vue', '.svelte'] },
  // .gitignore and friends borrow ini: '#' comments, nothing fancier needed.
  { id: 'ini', name: 'INI', family: 'cfg', extensions: ['.ini', '.cfg', '.conf', '.properties'], filenames: ['config', '.gitattributes', '.gitconfig', '.editorconfig', '.env', '.gitignore', '.dockerignore', '.npmignore'] },
  { id: 'java', name: 'Java', family: 'jvm', extensions: ['.java', '.jav'] },
  { id: 'javascript', name: 'JavaScript', family: 'ts', extensions: ['.js', '.mjs', '.cjs', '.es6', '.jsx'], filenames: ['jakefile'] },
  { id: 'json', name: 'JSON', family: 'json', extensions: ['.json', '.jsonc', '.har', '.code-workspace'], filenames: ['.babelrc', '.eslintrc', '.jshintrc', '.jscsrc', '.bowerrc', '.prettierrc'] },
  { id: 'julia', name: 'Julia', family: 'code', extensions: ['.jl'] },
  { id: 'kotlin', name: 'Kotlin', family: 'jvm', extensions: ['.kt', '.kts'] },
  { id: 'less', name: 'Less', family: 'css', extensions: ['.less'] },
  { id: 'lexon', name: 'Lexon', family: 'code', extensions: ['.lex'] },
  { id: 'liquid', name: 'Liquid', family: 'tpl', extensions: ['.liquid'] },
  { id: 'lua', name: 'Lua', family: 'php', extensions: ['.lua'] },
  { id: 'm3', name: 'Modula-3', family: 'code', extensions: ['.m3', '.i3', '.mg', '.ig'] },
  { id: 'markdown', name: 'Markdown', family: 'md', extensions: ['.md', '.markdown', '.mdown', '.mkd', '.mkdn', '.mdwn', '.mdtxt', '.mdtext'] },
  { id: 'mdx', name: 'MDX', family: 'md', extensions: ['.mdx'] },
  { id: 'mips', name: 'MIPS Assembly', family: 'code', extensions: ['.s'] },
  { id: 'msdax', name: 'DAX', family: 'sql', extensions: ['.dax', '.msdax'] },
  { id: 'mysql', name: 'MySQL', family: 'sql', extensions: [] },
  { id: 'objective-c', name: 'Objective-C', family: 'c', extensions: ['.m', '.mm'] },
  { id: 'pascal', name: 'Pascal', family: 'code', extensions: ['.pas', '.p', '.pp'] },
  { id: 'pascaligo', name: 'PascaLIGO', family: 'fp', extensions: ['.ligo'] },
  { id: 'perl', name: 'Perl', family: 'php', extensions: ['.pl', '.pm'] },
  { id: 'pgsql', name: 'PostgreSQL', family: 'sql', extensions: [] },
  { id: 'php', name: 'PHP', family: 'php', extensions: ['.php', '.php4', '.php5', '.phtml', '.ctp'] },
  { id: 'pla', name: 'PLA', family: 'code', extensions: ['.pla'] },
  { id: 'postiats', name: 'ATS', family: 'fp', extensions: ['.dats', '.sats', '.hats'] },
  { id: 'powerquery', name: 'Power Query', family: 'sql', extensions: ['.pq', '.pqm'] },
  { id: 'powershell', name: 'PowerShell', family: 'sh', extensions: ['.ps1', '.psm1', '.psd1'] },
  { id: 'proto', name: 'Protocol Buffers', family: 'tpl', extensions: ['.proto'] },
  { id: 'pug', name: 'Pug', family: 'tpl', extensions: ['.pug', '.jade'] },
  { id: 'python', name: 'Python', family: 'py', extensions: ['.py', '.pyw', '.rpy', '.cpy', '.gyp', '.gypi'] },
  { id: 'qsharp', name: 'Q#', family: 'code', extensions: ['.qs'] },
  { id: 'r', name: 'R', family: 'code', extensions: ['.r', '.rhistory', '.rmd', '.rprofile', '.rt'] },
  { id: 'razor', name: 'Razor', family: 'dotnet', extensions: ['.cshtml', '.razor'] },
  { id: 'redis', name: 'Redis', family: 'code', extensions: ['.redis'] },
  { id: 'redshift', name: 'Redshift', family: 'sql', extensions: [] },
  { id: 'restructuredtext', name: 'reStructuredText', family: 'md', extensions: ['.rst'] },
  { id: 'ruby', name: 'Ruby', family: 'rb', extensions: ['.rb', '.rbx', '.rjs', '.gemspec', '.rake'], filenames: ['Rakefile', 'rakefile', 'Gemfile'] },
  { id: 'rust', name: 'Rust', family: 'rs', extensions: ['.rs', '.rlib'] },
  { id: 'sb', name: 'Small Basic', family: 'code', extensions: ['.sb'] },
  { id: 'scala', name: 'Scala', family: 'jvm', extensions: ['.scala', '.sc', '.sbt'] },
  { id: 'scheme', name: 'Scheme', family: 'fp', extensions: ['.scm', '.ss', '.sch', '.rkt'] },
  { id: 'scss', name: 'SCSS', family: 'css', extensions: ['.scss'] },
  { id: 'shell', name: 'Shell', family: 'sh', extensions: ['.sh', '.bash', '.zsh', '.ksh'], filenames: ['.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.zshrc', '.zprofile', '.zshenv', '.zlogin'] },
  { id: 'sol', name: 'Solidity', family: 'code', extensions: ['.sol'] },
  { id: 'aes', name: 'Sophia', family: 'code', extensions: ['.aes'] },
  { id: 'sparql', name: 'SPARQL', family: 'sql', extensions: ['.rq', '.sparql'] },
  { id: 'sql', name: 'SQL', family: 'sql', extensions: ['.sql'] },
  { id: 'st', name: 'Structured Text', family: 'code', extensions: ['.st', '.iecst', '.iecplc', '.lc3lib', '.tcpou', '.tcdut', '.tcgvl', '.tcio'] },
  { id: 'swift', name: 'Swift', family: 'rs', extensions: ['.swift'] },
  { id: 'systemverilog', name: 'SystemVerilog', family: 'code', extensions: ['.sv', '.svh'] },
  { id: 'verilog', name: 'Verilog', family: 'code', extensions: ['.v', '.vh'] },
  { id: 'tcl', name: 'Tcl', family: 'sh', extensions: ['.tcl'] },
  { id: 'twig', name: 'Twig', family: 'tpl', extensions: ['.twig'] },
  { id: 'typescript', name: 'TypeScript', family: 'ts', extensions: ['.ts', '.tsx', '.cts', '.mts'] },
  { id: 'typespec', name: 'TypeSpec', family: 'tpl', extensions: ['.tsp'] },
  { id: 'vb', name: 'Visual Basic', family: 'dotnet', extensions: ['.vb'] },
  { id: 'wgsl', name: 'WGSL', family: 'code', extensions: ['.wgsl'] },
  { id: 'xml', name: 'XML', family: 'html', extensions: ['.xml', '.xsd', '.xsl', '.xslt', '.dtd', '.ascx', '.csproj', '.config', '.props', '.targets', '.wxi', '.wxl', '.wxs', '.xaml', '.svg', '.svgz', '.opf', '.plist', '.resx'] },
  { id: 'yaml', name: 'YAML', family: 'cfg', extensions: ['.yaml', '.yml'] },
  // Custom grammars (./grammars). Monaco has none of these.
  { id: 'haskell', name: 'Haskell', family: 'fp', extensions: ['.hs', '.lhs'] },
  { id: 'zig', name: 'Zig', family: 'rs', extensions: ['.zig'] },
  { id: 'nim', name: 'Nim', family: 'rs', extensions: ['.nim', '.nims', '.nimble'] },
  { id: 'ocaml', name: 'OCaml', family: 'fp', extensions: ['.ml', '.mli'] },
  { id: 'erlang', name: 'Erlang', family: 'fp', extensions: ['.erl', '.hrl'] },
  { id: 'fortran', name: 'Fortran', family: 'code', extensions: ['.f90', '.f95', '.f03', '.f08', '.f', '.for'] },
  { id: 'crystal', name: 'Crystal', family: 'rb', extensions: ['.cr'] },
  { id: 'groovy', name: 'Groovy', family: 'jvm', extensions: ['.groovy', '.gvy', '.gy', '.gsh', '.gradle'], filenames: ['Jenkinsfile'] },
  { id: 'prolog', name: 'Prolog', family: 'fp', extensions: ['.prolog', '.P'] },
  { id: 'toml', name: 'TOML', family: 'cfg', extensions: ['.toml'], filenames: ['Cargo.lock', 'Pipfile'] },
  // CMake has no grammar of its own; the makefile one is the closest fit.
  { id: 'makefile', name: 'Makefile / CMake', family: 'build', extensions: ['.mk', '.mak', '.cmake'], filenames: ['Makefile', 'makefile', 'GNUmakefile', 'CMakeLists.txt'] },
  { id: 'reel', name: 'Reel', family: 'html', extensions: ['.reel'] },
];

const withIcon = (r) => ({ ...r, filenames: r.filenames ?? [], icon: FAMILY[r.family][0], color: FAMILY[r.family][1] });
export const LANGUAGES = ROWS.map(withIcon);
export const PLAIN = { id: 'plaintext', name: 'Plain Text', family: 'code', extensions: [], filenames: [], icon: 'file', color: '' };
export const GRAMMARS = [haskell, zig, nim, ocaml, erlang, fortran, crystal, groovy, prolog, toml, makefile, reel];

const BY_FILE = new Map();
const BY_EXT = new Map();
for (const l of LANGUAGES) {
  for (const f of l.filenames) BY_FILE.set(f, l);
  for (const e of l.extensions) BY_EXT.set(e, l);
}

// Languages from extensions ({ id, name, extensions, filenames }). They win over Kiln's own matches, as installing a
// language extension in VS Code does. Returns an undo.
const EXTRA_FILE = new Map(), EXTRA_EXT = new Map();
export function addLanguages(rows) {
  const added = [];
  for (const r of rows) {
    const l = { family: 'code', ...r, filenames: r.filenames ?? [], extensions: r.extensions ?? [], icon: 'file-code', color: '' };
    for (const f of l.filenames) { EXTRA_FILE.set(f, l); added.push([EXTRA_FILE, f]); }
    for (const e of l.extensions) { EXTRA_EXT.set(e.toLowerCase(), l); added.push([EXTRA_EXT, e.toLowerCase()]); }
  }
  return () => added.forEach(([m, k]) => m.delete(k));
}

// Exact file name first (Dockerfile, .bashrc), then the extension. The exact-case extension wins, so .P and .p differ; otherwise the match ignores case (.R is R).
export function languageForPath(path) {
  const name = String(path).split('/').pop();
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const lang = EXTRA_FILE.get(name) ?? EXTRA_EXT.get(ext.toLowerCase()) ?? BY_FILE.get(name) ?? BY_EXT.get(ext) ?? BY_EXT.get(ext.toLowerCase()) ?? PLAIN;
  // <name>.model.js, .model.py, .model.reel: the highlighting of the last extension, with the 3D model icon.
  return /\.model\.(js|py|reel)$/i.test(name) ? { ...lang, icon: 'box' } : lang;
}

// Monaco needs each custom language registered, its brackets and comments set, and its tokenizer, before any model uses it.
export function registerLanguages(monaco) {
  for (const g of GRAMMARS) {
    monaco.languages.register({ id: g.id });
    monaco.languages.setLanguageConfiguration(g.id, g.conf);
    monaco.languages.setMonarchTokensProvider(g.id, g.language);
  }
}
