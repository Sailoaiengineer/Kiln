// TextMate grammars from extensions, through vscode-textmate and the Oniguruma regex engine (WebAssembly),
// turned into Monaco tokens. Monaco colours a token by its name, so each token is named by its most useful scope.
// Both packages are CommonJS: take the default export, which works in Node and in Vite.
import textmate from 'vscode-textmate';
import oniguruma from 'vscode-oniguruma';

const { Registry, parseRawGrammar, INITIAL } = textmate;
const { loadWASM, createOnigScanner, createOnigString } = oniguruma;

class State {
  constructor(stack) { this.stack = stack; }
  clone() { return new State(this.stack); }
  equals(o) { return o instanceof State && (o.stack === this.stack || !!o.stack?.equals?.(this.stack)); }
}

// The deepest scope that a theme is likely to colour: skip meta.* wrappers and the language root (source.x, text.x).
// A delimiter (the quotes of a string, the \ of a command) takes the scope around it, so it looks as it does in VS Code.
export function tokenName(scopes) {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i];
    if (s.startsWith('meta.') || (i === 0 && /^(source|text)\./.test(s))) continue;
    if (s.startsWith('punctuation.definition.')) {
      const outer = scopes.slice(1, i).reverse().find((x) => !x.startsWith('meta.') && !x.startsWith('punctuation.'));
      if (outer) return outer;
    }
    return s;
  }
  return '';
}

// grammars: [{ scopeName, path, language, injectTo, read: () => Promise<string> }]. loadWasm: () => Promise<ArrayBuffer>.
export function createTextmate({ grammars, loadWasm }) {
  let onig = null;
  const engine = () => (onig ??= Promise.resolve(loadWasm()).then((buf) => loadWASM(buf)).then(() => ({ createOnigScanner: (p) => createOnigScanner(p), createOnigString: (s) => createOnigString(s) })));
  const byScope = new Map(grammars.map((g) => [g.scopeName, g]));
  const registry = new Registry({
    onigLib: engine(),
    loadGrammar: async (scope) => {
      const g = byScope.get(scope);
      if (!g) return null; // an embedded language Kiln has no grammar for: left uncoloured
      return parseRawGrammar(await g.read(), g.path);
    },
    getInjections: (scope) => grammars.filter((g) => g.injectTo.includes(scope)).map((g) => g.scopeName),
  });
  // Monaco TokensProvider for one language's root grammar. Lines are cut at 20,000 characters, as VS Code does.
  async function provider(scopeName) {
    const grammar = await registry.loadGrammar(scopeName);
    if (!grammar) throw new Error(`No grammar for ${scopeName}`);
    return {
      getInitialState: () => new State(INITIAL),
      tokenize(line, state) {
        const r = grammar.tokenizeLine(line.length > 20000 ? line.slice(0, 20000) : line, state.stack, 500);
        const tokens = [];
        for (const t of r.tokens) { const name = tokenName(t.scopes); if (tokens.at(-1)?.scopes !== name) tokens.push({ startIndex: t.startIndex, scopes: name }); }
        return { endState: new State(r.ruleStack), tokens };
      },
    };
  }
  return { provider };
}
