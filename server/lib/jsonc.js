// JSON with comments and trailing commas, as VS Code writes theme, snippet and language files. Shared with the client.
export function parseJsonc(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      out += s.slice(i, j + 1); i = j;
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? s.length : end + 1;
    } else out += c;
  }
  // Trailing commas: a comma followed only by whitespace before } or ]. Strings were copied whole above, so
  // this pass must skip them too.
  let clean = '';
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c === '"') {
      let j = i + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      clean += out.slice(i, j + 1); i = j;
    } else if (c === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] !== '}' && out[j] !== ']') clean += c;
    } else clean += c;
  }
  return JSON.parse(clean, (k, v) => (k === '__proto__' ? undefined : v));
}
