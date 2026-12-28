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
const TEXT = ['hello', ' ', '  ', '\n', '\n\n  \n', 'x & y', '&amp;', '&lt;b&gt;', '&nbsp;x', '&copy;', '&#128;', '&#0;', '&#xD800;', '&unknown;', '{n}', '{s}', '{ spaced }', '{a[1]}', '{o.x}', '<', '>', '"', "'", '&', '&amp', '{x', 'y}', '{}', '{ }', 'héllo wörld 😀', '\t', 'Ünïcode', 'AI-written seamless cutting-edge', '{"a"}', '{`t${n}`}', '{1/3}', '{0.1 + 0.2}'];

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

/** A full .reel page with a random body, usually valid enough to compile. */
export function genMarkup(rng) {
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
