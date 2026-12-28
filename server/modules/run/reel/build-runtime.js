// Builds the Reel runtime that the preview serves (committed in ./runtime). Rebuild when the Reel runtime changes:
//   node server/modules/run/reel/build-runtime.js /path/to/reel
// It bundles <reel>/runtime/index.js with its own node_modules (gsap, lenis, three) and base.css into runtime/runtime.js,
// and each <reel>/runtime/looks/<name>.css into runtime/looks/<name>.js. The preview maps 'reel/runtime' and
// 'reel/looks/<name>.css' to those files with an import map, so importing a stylesheet becomes a module that adds it.
import { build } from 'vite';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const reel = resolve(process.argv[2] ?? '');
const out = join(dirname(fileURLToPath(import.meta.url)), 'runtime');
const looks = readdirSync(join(reel, 'runtime', 'looks')).filter((f) => f.endsWith('.css')).map((f) => f.slice(0, -4));

// Stylesheets become modules that append a <style> element. The id carries no .css suffix, so Vite's CSS pipeline skips it.
const cssAsModule = {
  name: 'css-as-module',
  enforce: 'pre',
  resolveId(source, importer) {
    if (!source.endsWith('.css')) return null;
    return `\0${resolve(importer ? dirname(importer) : reel, source)}.as-module.js`;
  },
  load(id) {
    if (!id.startsWith('\0') || !id.endsWith('.css.as-module.js')) return null;
    const css = readFileSync(id.slice(1, -'.as-module.js'.length), 'utf8');
    return `const s = document.createElement('style'); s.textContent = ${JSON.stringify(css)}; document.head.append(s);\nexport default 0;`;
  },
};

// The Draco decoder files are ?url imports used only for compressed .glb models, which a text-only project cannot hold.
// three's DRACOLoader still names its decoder files with new URL(), so base './' makes those relative and they 404 harmlessly.
const noDecoderFiles = {
  name: 'no-decoder-files',
  enforce: 'pre',
  resolveId: (source) => (source.endsWith('?url') ? `\0no-file:${source}` : null),
  load: (id) => (id.startsWith('\0no-file:') ? 'export default "";' : null),
};

// The runtime names frame images /frames/<dir>/..., which is Kiln's root. Relative to the page they land in public/frames/
// of the project. Fails the build if Reel's source no longer has that URL, so the patch cannot go stale silently.
const relativeFrames = {
  name: 'relative-frames',
  transform(code, id) {
    if (!id.endsWith('/sequence.js')) return null;
    const from = '`/frames/${this.dir}';
    if (!code.includes(from)) throw new Error('reel sequence.js: frame URL not found; update build-runtime.js');
    return code.replace(from, '`public/frames/${this.dir}');
  },
};

const bundle = (name, input) => build({
  root: reel,
  configFile: false,
  publicDir: false,
  base: './',
  logLevel: 'warn',
  plugins: [cssAsModule, noDecoderFiles, relativeFrames],
  build: {
    outDir: out,
    emptyOutDir: false,
    minify: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input,
      preserveEntrySignatures: 'strict', // keeps the exports (reel, start) that the page imports
      output: { format: 'es', inlineDynamicImports: true, entryFileNames: `${name}.js` },
    },
  },
});

rmSync(out, { recursive: true, force: true });
await bundle('runtime', join(reel, 'runtime', 'index.js'));
for (const look of looks) await bundle(`looks/${look}`, join(reel, 'runtime', 'looks', `${look}.css`));
rmSync(join(out, 'assets'), { recursive: true, force: true }); // the decoder files (see noDecoderFiles)
console.log(`reel runtime: runtime/runtime.js, looks: ${looks.map((l) => `looks/${l}.js`).join(', ') || 'none'}`);
