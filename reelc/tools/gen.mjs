// Seeded generators for the differential harness: random Reel markup and random expressions.
export class PRNG {
  constructor(seed) { this.s = (seed >>> 0) || 1; }
  next() { let x = this.s; x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; this.s = x; return x / 4294967296; }
  int(n) { return Math.floor(this.next() * n); }
  pick(a) { return a[this.int(a.length)]; }
  chance(p) { return this.next() < p; }
}

const TAGS = ['div', 'p', 'span', 'a', 'b', 'i', 'em', 'li', 'ul', 'ol', 'h1', 'h2', 'section', 'pre', 'script', 'style', 'textarea', 'br', 'img', 'input', 'hr', 'param', 'Div', 'P', 'BR', 'Br', 'table', 'tr', 'td', 'option', 'select', 'label', 'button', 'x-foo', 'my-el', 'svg', 'path', 'wbr', 'col', 'thead', 'dd', 'dt', 'dl', 'nav', 'header', 'footer', 'main', 'article', 'blockquote'];
const REEL = ['beat', 'bars', 'bar', 'line', 'point', 'compare', 'side', 'facts', 'fact', 'cta', 'fine', 'end', 'light', 'nav', 'logo', 'stack', 'marquee', 'scramble', 'count', 'step', 'section', 'horizontal', 'when', 'menu', 'form', 'field', 'video', 'image', 'audio', 'still', 'model', 'haze', 'grain', 'vignette', 'progress', 'loader', 'intro', 'cursor', 'magnetic', 'hover', 'meta', 'seo', 'theme', 'font', 'dust', 'let', 'if', 'else', 'each', 'data', 'snap', 'slot', 'component', 'shader', 'bloom', 'fog', 'lightrays', 'snap', 'clip', 'ride', 'bogus', 'beet', 'camera', 'bar'];
const ATTRS = ['class', 'id', 'href', 'src', 'alt', 'value', 'max', 'label', 'pos', 'at', 'from', 'to', 'pin', 'snap', 'length', 'frames', 'seq', 'name', 'as', 'in', 'test', 'whatsapp', 'type', 'title', 'data-x', 'aria-label', 'style', 'lenght', 'split', 'parallax', 'bg', 'ink', 'fonts', 'brand', 'mark', 'for', 'to', 'speed', 'reverse', 'phone', 'desktop', 'required', 'hidden', 'rows', 'placeholder', 'start', 'end', 'strength', 'scale', 'unit', 'kicker', 'title', 'props', 'src', 'css', 'look', 'lang', 'description', 'jsonld', 'url', 'image', 'color', 'count', 'index', 'text', '__proto__', 'constructor', 'toString', 'Id', 'DATA-X'];
const VALUES = ['"a"', "'b'", '"1"', '""', '"{x}"', '"{1+2}"', '"{nope}"', '"{ a }"', '"{a[0]}"', '"x &amp; y &lt;z&gt; &quot;q&quot; &copy; &#65; &#x42; &nbsp;"', '"&amp"', '"&notit;"', '"&amp;amp;"', "\"it's\"", '"a\nb"', '"120%"', '"0.5"', '"-3"', '"http://x.y"', '"https://x.y/z"', '"/a.webp"', '"#top"', '"{[1,2]}"', '"{s}"', '"{n}"', '"{true}"', '"{null}"', '"{undefined}"', "'{o.x}'", '"{o}"', '""', '"  spaced  "', 'unquoted', 'a/b', '{x}', '"a{b"', '"{{x}}"'];
const TEXT = ['\r\n', '\r', 'a\r\nb', '\u{1F600}\u{10FFFF}', 'x\u0301', 'hello', ' ', '  ', '\n', '\n\n  \n', 'x & y', '&amp;', '&lt;b&gt;', '&nbsp;x', '&copy;', '&#128;', '&#0;', '&#xD800;', '&unknown;', '{n}', '{s}', '{ spaced }', '{a[1]}', '{o.x}', '<', '>', '"', "'", '&', '&amp', '{x', 'y}', '{}', '{ }', 'héllo wörld 😀', '\t', 'Ünïcode', 'AI-written seamless cutting-edge', '{"a"}', '{`t${n}`}', '{1/3}', '{0.1 + 0.2}'];

const q = s => (s.includes('"') ? `'${s}'` : `"${s}"`);

function genAttrs(rng) {
  const n = rng.int(4);
  let out = '';
  for (let i = 0; i < n; i++) {
    const r = rng.next();
    const name = rng.pick(ATTRS);
    if (r < 0.15) out += ` ${name}`;
    else if (r < 0.3) out += ` ${name}=${rng.pick(VALUES)}`;
    else if (r < 0.4) out += ` ${name}=${rng.pick(['"', "'"])}${rng.pick(TEXT)}${rng.pick(['"', "'"])}`;
    else out += ` ${name}=${rng.pick(VALUES)}`;
  }
  return out;
}

function genNode(rng, depth) {
  const r = rng.next();
  if (depth > 4 || r < 0.25) return rng.pick(TEXT);
  if (r < 0.3) return rng.pick(['<!-- c -->', '<!--x-->', '<!-- {n} -->', '<!-- unclosed']);
  if (r < 0.33) return rng.pick(['</span>', '</div >', '</P>', '</nope>', '</a/>', '<br/>', '<hr/>', '<img src="x"/>']);
  const isReel = rng.chance(0.45);
  const tag = isReel ? rng.pick(REEL) : rng.pick(TAGS);
  const selfClose = rng.chance(0.15);
  const attrs = genAttrs(rng);
  if (selfClose) return `<${tag}${attrs} />`;
  let kids = '';
  const kn = rng.int(4);
  for (let i = 0; i < kn; i++) kids += genNode(rng, depth + 1);
  const close = rng.chance(0.85) ? `</${tag}>` : '';
  return `<${tag}${attrs}>${kids}${close}`;
}

// components with slots used inside each / if / let / nested components; mostly valid, sometimes broken on purpose
const COMBO_LISTS = ['[1, 2, 3]', '["a", "b"]', '[]', 'a', 's', '[1, [2]]', 'o', '"ab"', 'null'];
const COMBO_TESTS = ['1 > 0', 'i', '0', 'i === 2', 'a.length', 'nope', '!i'];
function genComboNode(rng, depth) {
  const r = rng.next();
  if (depth > 2 || r < 0.2) return rng.pick(['<card x="1" y="2">in</card>', '<card>no props</card>', '<card x="{i}" y="{i * 2}">{i}<slot /></card>', '<slot />', '<b>{i}</b>', 'text {i} ', '<card x="{i}" y="{i}"><slot>deep</slot></card>']);
  if (r < 0.45) return `<each in="${rng.pick(COMBO_LISTS)}" as="i">${genComboNode(rng, depth + 1)}${genComboNode(rng, depth + 1)}</each>`;
  if (r < 0.6) return `<if test="${rng.pick(COMBO_TESTS)}">${genComboNode(rng, depth + 1)}</if><else>${genComboNode(rng, depth + 1)}</else>`;
  if (r < 0.7) return `<let name="${rng.pick(['i', 'x', 'k', 'n'])}" value="{${rng.pick(['1+1', '"s"', '[1,2]', 'null', 'i * 3'])}}" />${genComboNode(rng, depth + 1)}`;
  if (r < 0.8) return `<card x="{i}" y="{${rng.pick(['i', 'x', 'undefined'])}}"><card x="${rng.pick(['"q"', '{i}'])}" y="3">${genComboNode(rng, depth + 1)}</card></card>`;
  return `<div class="w">${genComboNode(rng, depth + 1)}</div>`;
}
function genComboPage(rng) {
  let body = rng.chance(0.9) ? `<component name="card" props="x, y"><div class="c" title="{x}">{y} <slot /></div></component>\n` : '';
  const n = 1 + rng.int(3);
  for (let i = 0; i < n; i++) body += genComboNode(rng, 0) + '\n';
  return `<reel title="t">${body}</reel>`;
}

/** A full .reel page with a random body, usually valid enough to compile. */
export function genMarkup(rng) {
  if (rng.chance(0.1)) return genComboPage(rng);
  if (rng.chance(0.35)) return genScenePage(rng);
  const attrs = rng.chance(0.9) ? ' title="t"' : '';
  const extra = rng.chance(0.3) ? ' look="none"' : '';
  let body = '';
  const n = 1 + rng.int(5);
  for (let i = 0; i < n; i++) body += genNode(rng, 0);
  const pre = rng.chance(0.2) ? '<clip id="c1" frames="2" alt="a">' : '';
  const post = pre ? '</clip>' : '';
  return `<reel${attrs}${extra}>${pre}${body}${post}</reel>`;
}

const BIN = ['+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<', '>', '<=', '>=', '&&', '||', '??', '&', '|', '^', '<<', '>>', '>>>'];
const UN = ['-', '+', '!', '~', 'typeof ', 'void '];
const NUMS = ['0', '1', '2', '-1', '3.5', '0.1', '1e21', '1e-7', '123456789012345680000', '-0', '1/3', '2.5', '1e300', '5e-324', '0xff', '0o17', '0b101', '.5', '1_000', '017', '9007199254740993'];
const STRS = ["'a'", '"b c"', "''", "'é'", "'\\u0041'", "'x\\ty'", "'😀'", "'12px'", "'  3  '", "'1,2'"];

/** The forms the parser reads without its general path: a name, a.b.c, a number, a string, or two of
 *  those with one operator (spaces only between tokens). */
export function genSimple(rng) {
  const names = ['a', 's', 'n', 'o', 'undefined', 'a.length', 'o.x', 'o.missing', 'o.x.y', 'a[0]', 'n.toFixed', 's.length', 'in', 'Math.PI'];
  const operand = () => (rng.chance(0.5) ? rng.pick(names) : rng.pick(['0', '7', '015', '08', '1e3', '12345678901234567', '2.5', "'x y'", '"q"', "''", '5_0']));
  const op = rng.pick(['', '', ' + ', '+', ' - ', '*', ' / ', ' % ', ' < ', ' === ']);
  return op === '' ? operand() : `${operand()}${op}${operand()}`;
}

/** A ++ or -- whose operand is not a plain name: a call is a run-time error, a literal an early one. */
export function genPrefix(rng) {
  return `${rng.pick(['--', '++', '- -', '-'])}${rng.pick(['f()', 'a.map(x => x)', '(a)', '(f())', '1', '(1)', 'o.x', 'o?.x', 'o?.m()', '1.5.toFixed(0)', '"s"', 'f?.()', '(f(), 1)', '-a', 'new f()', 'this', '[1].map(x => x)'])}`;
}

export function genExpr(rng, depth = 0) {
  if (depth === 0 && rng.chance(0.25)) return genSimple(rng);
  if (depth === 0 && rng.chance(0.05)) return genPrefix(rng);
  const r = rng.next();
  if (depth > 3 || r < 0.2) {
    const k = rng.int(10);
    if (k < 3) return rng.pick(NUMS);
    if (k < 5) return rng.pick(STRS);
    if (k < 6) return rng.pick(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
    return rng.pick(['a', 's', 'n', 'o', 'a.length', 'o.x', 'o.y', 'a[0]', 'a[1]', 'a[3][1]', 'a[10]', 'o["2"]', 'o.missing', 'a.length']);
  }
  if (r < 0.35) return `(${genExpr(rng, depth + 1)} ${rng.pick(BIN)} ${genExpr(rng, depth + 1)})`;
  if (r < 0.4) return `${rng.pick(UN)}${genExpr(rng, depth + 1)}`;
  if (r < 0.45) return `(${genExpr(rng, depth + 1)} ? ${genExpr(rng, depth + 1)} : ${genExpr(rng, depth + 1)})`;
  if (r < 0.5) return `[${genExpr(rng, depth + 1)}, ${genExpr(rng, depth + 1)}]`;
  if (r < 0.53) return `{k: ${genExpr(rng, depth + 1)}, "x y": ${genExpr(rng, depth + 1)}}`;
  if (r < 0.56) return `\`t\${${genExpr(rng, depth + 1)}}u\``;
  if (r < 0.6) return `a.map(x => ${rng.pick(['x', 'x * 2', 'x + 1', 'typeof x', '[x]', 'String(x)'])})`;
  if (r < 0.63) return `a.filter(x => ${rng.pick(['x', '!x', 'x !== null', 'typeof x === "number"'])}).length`;
  if (r < 0.66) return `${rng.pick(['s', 'String(n)', '"a-b-c"', 'n + ""'])}.${rng.pick(['toUpperCase()', 'split("-")', 'slice(1, -1)', 'padStart(6, "0")', 'replace("a", "X")', 'replaceAll("-", "+")', 'indexOf("b")', 'includes("é")', 'trim()', 'repeat(2)', 'charAt(1)', 'at(-1)', 'substring(2)', 'substr(1, 2)', 'startsWith("a")', 'endsWith("z")', 'concat("!", 1)', 'lastIndexOf("-")', 'charCodeAt(0)'])}`;
  if (r < 0.69) return `${rng.pick(['n', '2.5', '1234.5678', '0.000001', '-1.5', '1e21'])}.toFixed(${rng.int(4)})`;
  if (r < 0.72) return `Math.${rng.pick(['round', 'floor', 'ceil', 'abs', 'sqrt', 'trunc', 'sign'])}(${genExpr(rng, depth + 1)})`;
  if (r < 0.75) return `Math.${rng.pick(['max', 'min', 'pow', 'hypot', 'atan2'])}(${genExpr(rng, depth + 1)}, ${genExpr(rng, depth + 1)})`;
  if (r < 0.78) return `JSON.stringify(${rng.pick(['a', 'o', 'n', 's', 'a[3]'])}${rng.pick(['', ', null, 2', ', null, "\\t"'])})`;
  if (r < 0.8) return `${rng.pick(['Object.keys', 'Object.values', 'Object.entries'])}(${rng.pick(['o', 'a', '"ab"'])})`;
  if (r < 0.83) return `${rng.pick(['Number', 'String', 'Boolean', 'parseInt', 'parseFloat'])}(${genExpr(rng, depth + 1)})`;
  if (r < 0.85) return `a.join(${rng.pick(['', '"-"', '""'])})`;
  if (r < 0.87) return `a.slice(${rng.int(3)}).concat([1])`;
  if (r < 0.89) return `[...a, ${genExpr(rng, depth + 1)}].length`;
  if (r < 0.91) return `o?.${rng.pick(['x', 'nope'])}?.${rng.pick(['length', 'y'])}`;
  if (r < 0.93) return `a.reduce((acc, x) => acc, 0)`;
  if (r < 0.95) return `a.sort().length`;
  return `(${genExpr(rng, depth + 1)})`;
}

// ---- 3D scenes: <scene>, the nodes, keys, components and import from modeler. Mostly valid; broken values at a set rate ----
const SHAPES = ['sphere', 'box', 'blob', 'lathe', 'tube', 'extrude', 'custom', 'vase', 'terrain', 'torus-knot', 'star', 'ring'];
const MATS = ['gold', 'satin', 'glass', 'wire', 'emissive', 'ceramic', 'metal'];
const VECS = ['"0 1 0"', '"1"', '"-2.5 0 1e2"', '"0 0 0"', '"2 1 2"', '"0.5 1 3"'];
const PATHS = ['"0 1 5, 2 1 4"', '"0 1 5"', '"1 2 3, 4 5 6, 7 8 9"'];
const UNITS = ['"0"', '"1"', '"0.5"', '"0.25"'];
const SCENE_NUMS = ['"2"', '"-3"', '"0.25"', '"1e3"', '"6"', '"2.5"'];
const POINTS = ['"0 0, 1 1"', '"0 0, 1 0.5, 0.6 2"', '"0 0, 0.6 0.1, 0.8 1, 0.5 2"', '"[[0,0,0],[1,0,0],[0,1,0]]"', '"[[0,0,0],[1,0,0],[0,1,0],[1,1,1]]"', '"0 0 0, 1 1 1"'];
const FACES = ['"[[0,1,2]]"', '"[[0,1,2],[1,2,3]]"'];
const SCATTERS = ['"ring 5"', '"box 4 2 4"', '"sphere 6"', '"grid 6"', '"surface 2"', '"ring 2.5"', '"sphere 0.5"', '"grid 1e1"', '"ring 0"', '"ring -1"', '"box 1 2"', '"surface 0x10"', '"ring  "'];
const HEIGHTS = ['"100vh"', '"80svh"', '"50%"', '"12px"', '"1.5rem"'];
const ENVS = ['"sunset"', '"studio"', '"neon"', '"dawn"'];
const QUALITIES = ['"low"', '"high"', '"medium"'];
const ALTS = ['"A chair"', '"a &quot;b&quot; &lt;c&gt;"', '"x &amp; y"', '"{1 + 1} vases"'];
const PROJECTS = ['"Chair Shop"', '"A &amp; B"', '"Lamps"', '"Ünï"'];
const OBJECTS = ['"chair"', '"desk lamp"'];
const BROKEN = ['"nope"', '"moon"', '"ultra"', '"1 2"', '"a b c"', '"{x}"', '"100"', '"1.5"', '"-1"', '"abc"', '"[[0,0]]"', '"[[0,1,9]]"', '"0 1 5,"', '""', '"x y, 1 2"'];
const MODELER_OK = ['import from modeler (Chair Shop) (chair)', 'import from modeler (Chair Shop)', 'import from modeler "Chair Shop" chair', "import from modeler 'Lamps' 'desk lamp'", 'import from modeler Lamps desk', '  import from modeler (Indent) (obj)'];
const MODELER_BAD = ['import from modeler', 'import from modeler is great.', 'import from modeler (x) and more', 'import from modeler ("")', 'import from modeler Chair Shop extra', 'import from modeler (a&b) (c<d)', 'import from modelerX (a)', 'import from modeler (a)\r'];
const pickModeler = rng => (rng.chance(0.08) ? rng.pick(MODELER_BAD) : rng.pick(MODELER_OK));

/** attributes from the pools; a set share of them broken */
function sceneAttrs(rng, pairs) {
  let out = '';
  for (const [name, pool] of pairs) {
    if (!rng.chance(0.45)) continue;
    out += ` ${name}=${rng.chance(0.06) ? rng.pick(BROKEN) : rng.pick(pool)}`;
  }
  return out;
}

const NODE_ATTRS = {
  mesh: [['shape', SHAPES], ['material', MATS], ['color', ['"#fff"', '"red"']], ['pos', VECS], ['rot', VECS], ['scale', VECS], ['size', VECS], ['detail', SCENE_NUMS], ['seed', SCENE_NUMS], ['opacity', UNITS], ['rough', UNITS], ['metal', UNITS], ['glow', SCENE_NUMS], ['spin', VECS], ['float', UNITS], ['count', SCENE_NUMS], ['wave', ['"0"', '"2.5"', '"4"', '"-1"', '"1e0"']], ['scatter', SCATTERS], ['vary', UNITS], ['points', POINTS], ['faces', FACES], ['name', ['"a&amp;b"', '"n"']]],
  group: [['pos', VECS], ['rot', VECS], ['scale', VECS], ['spin', VECS], ['float', UNITS], ['name', ['"g"']]],
  lamp: [['type', ['"key"', '"fill"', '"rim"', '"area"', '"spot"']], ['color', ['"#fff"']], ['power', SCENE_NUMS], ['pos', VECS], ['target', PATHS], ['size', ['"2 3"', '"1"']], ['shadow', ['"soft"']]],
  particles: [['type', ['"dust"', '"stars"', '"embers"']], ['count', SCENE_NUMS], ['color', ['"#fff"']], ['size', VECS], ['area', VECS], ['speed', SCENE_NUMS]],
  ground: [['type', ['"shadow"', '"mirror"', '"water"']], ['color', ['"#111"']], ['y', SCENE_NUMS], ['size', ['"20"', '"0 0 0"']], ['rough', UNITS]],
  key: [['at', ['"0"', '"1"', '"0.5"', '"0.25"']], ['pos', VECS], ['rot', VECS], ['scale', VECS], ['target', PATHS], ['fov', SCENE_NUMS], ['color', ['"#fff"']], ['opacity', UNITS], ['glow', SCENE_NUMS]],
};
const SCENE_ATTRS = [['pin', ['""']], ['length', ['"120%"', '"150"']], ['height', HEIGHTS], ['env', ENVS], ['quality', QUALITIES], ['bg', ['"none"', '"#000"']], ['fog', UNITS], ['exposure', SCENE_NUMS], ['bloom', SCENE_NUMS], ['dof', UNITS], ['camera', PATHS], ['target', PATHS], ['fov', SCENE_NUMS], ['orbit', SCENE_NUMS], ['drift', UNITS], ['scrub', ['"1"', '"instant"']], ['out', ['"fade"']], ['snap', ['"0 1"', '""']], ['class', ['"dark"']], ['id', ['"hero"']], ['data-mood', ['"calm"']]];

function genNodeKid(rng, depth) {
  const r = rng.next();
  if (depth > 3) return `\n${pickModeler(rng)}\n`;
  if (r < 0.08) return `\n${pickModeler(rng)}\n`;
  if (r < 0.4) return `<key at=${rng.chance(0.93) ? rng.pick(['"0"', '"1"', '"0.5"', '"0.25"']) : rng.pick(BROKEN)}${sceneAttrs(rng, NODE_ATTRS.key.slice(1))} />`;
  if (r < 0.5) return genSceneNode(rng, depth + 1);
  if (r < 0.58) return `<each in="[1, 2]" as="i">${genSceneNode(rng, depth + 1)}</each>`;
  if (r < 0.64) return `<if test="${rng.pick(['true', 'false', '1 == 1'])}">${genSceneNode(rng, depth + 1)}</if><else>${genSceneNode(rng, depth + 1)}</else>`;
  if (r < 0.68) return `<when desktop>${genSceneNode(rng, depth + 1)}</when>`;
  if (r < 0.72) return `<orb x="2">${rng.chance(0.5) ? '<key at="0" />' : ''}</orb>`;
  if (r < 0.76) return `<beat at="0.5"><p>copy</p>${genSceneNode(rng, depth + 1)}</beat>`;
  if (r < 0.8) return `<h1 split="words" from="opacity:0" at="0.1">Title {1 + 1}</h1>`;
  if (r < 0.86) return `<import from="modeler" project=${rng.pick(PROJECTS)}${rng.chance(0.5) ? ` object=${rng.pick(OBJECTS)}` : ''}${sceneAttrs(rng, [['pos', VECS], ['spin', VECS], ['float', UNITS], ['name', ['"c"']]])}>${rng.chance(0.3) ? '<key at="0" />' : ''}</import>`;
  return genSceneNode(rng, depth + 1);
}

function genSceneNode(rng, depth = 0) {
  const kinds = Object.keys(NODE_ATTRS);
  const kind = rng.chance(0.06) ? rng.pick(['scene', 'key', 'beat', 'p']) : rng.pick(kinds);
  if (kind === 'scene') return `<scene alt="inner">${rng.pick(['', '<mesh shape="box" />'])}</scene>`;
  if (kind === 'p') return `<p>x</p>`;
  if (kind === 'beat') return `<beat at="0">${genSceneNode(rng, depth + 1)}</beat>`;
  if (kind === 'key') return `<key at="0"${sceneAttrs(rng, NODE_ATTRS.key.slice(1))} />`;
  const attrs = sceneAttrs(rng, NODE_ATTRS[kind]);
  if (rng.chance(0.2)) return `<${kind}${attrs} />`;
  let kids = '';
  const n = rng.int(3);
  for (let i = 0; i < n; i++) kids += genNodeKid(rng, depth + 1);
  return `<${kind}${attrs}>${kids}${rng.chance(0.93) ? `</${kind}>` : ''}`;
}

/** A scene page: components, scenes with nodes, keys and import lines, sometimes broken on purpose */
export function genScenePage(rng) {
  let body = '';
  if (rng.chance(0.4)) body += `<component name="orb" props="x"><mesh shape="sphere" pos="{x} 0 0"><slot /></mesh></component>\n`;
  if (rng.chance(0.15)) body += `${rng.pick(['<script>', '<pre>', '<!--', '<style>'])}\n${pickModeler(rng)}\n${rng.pick(['</script>', '</pre>', '-->', '</style>', ''])}\n`;
  const scenes = 1 + rng.int(2);
  for (let s = 0; s < scenes; s++) {
    if (rng.chance(0.04)) { body += genSceneNode(rng); continue; }
    let inner = '';
    const n = 1 + rng.int(4);
    for (let i = 0; i < n; i++) inner += `\n  ${rng.chance(0.15) ? pickModeler(rng) + '\n  ' : ''}${genNodeKid(rng, 1)}`;
    const alt = rng.chance(0.97) ? ` alt=${rng.pick(ALTS)}` : '';
    body += `<scene${alt}${sceneAttrs(rng, SCENE_ATTRS)}>${inner}\n${rng.chance(0.97) ? '</scene>' : ''}\n`;
  }
  if (rng.chance(0.15)) body += `<p>${rng.pick(['We import from modeler (Chair) today.', 'text'])}</p>\n`;
  if (rng.chance(0.3)) body += `${pickModeler(rng)}\n`;
  return `<reel title="t">\n${body}</reel>`;
}

// no lone surrogates: reelc keeps text as UTF-8 (a documented limit), so their output differs
const JSON_STR = ['a', 'é', '😀', ' ', '\\n', '\\"', '\\\\', '\\/', '\\b\\f\\t\\r', '\\u0041', '\\ud83d\\ude00', '\\u12', '\\x41', '\t', '\u0001', 'ü'];
const JSON_NUM = ['0', '-0', '1', '-1.5', '1e3', '1E-2', '1.', '.5', '01', '-', '1e', '12345678901234567890', '1.7976931348623157e309', '2.5e+3'];

function genJsonValue(rng, depth) {
  const r = rng.next();
  if (depth > 3 || r < 0.3) {
    const k = rng.int(5);
    if (k === 0) return rng.pick(JSON_NUM);
    if (k === 1) return rng.pick(['true', 'false', 'null', 'tru', 'nul', 'NaN']);
    return `"${Array.from({ length: rng.int(4) }, () => rng.pick(JSON_STR)).join('')}"`;
  }
  if (r < 0.65) return `[${Array.from({ length: rng.int(4) }, () => genJsonValue(rng, depth + 1)).join(rng.pick([', ', ',', ' ,']))}]`;
  return `{${Array.from({ length: rng.int(4) }, () => `${rng.pick(['"k"', '"é"', '"a b"', '"0"', '"2"', '"01"', 'k', '"\\u00e9"'])}${rng.pick([': ', ':', ' : '])}${genJsonValue(rng, depth + 1)}`).join(', ')}}`;
}

/** JSON text for a <data> file: mostly valid, sometimes damaged at a random place (error wording). */
export function genJsonText(rng) {
  let text = rng.chance(0.1) ? rng.pick(['', ' ', '"x"', '\n[1]\n']) : genJsonValue(rng, 0);
  if (rng.chance(0.4) && text.length) {
    const at = rng.int(text.length);
    const r = rng.next();
    if (r < 0.4) text = text.slice(0, at) + text.slice(at + 1);
    else if (r < 0.8) text = text.slice(0, at) + rng.pick(['"', '\\', ',', ':', ']', '}', '{', '[', 'x', '1', ' ', '\u00e9', '\n', '\t', '-', '.']) + text.slice(at);
    else text = text.slice(0, at);
  }
  return text;
}
