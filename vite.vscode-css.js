// VS Code's stylesheets are imported as text by its own code, which adds them to the page.
export const vscodeCss = {
  name: 'vscode-css', enforce: 'pre',
  async resolveId(source, importer, options) {
    if (!source.endsWith('.css')) return;
    const r = await this.resolve(source, importer, { ...options, skipSelf: true });
    if (r && /node_modules[\\/]@codingame[\\/]monaco-vscode.*\.css$/.test(r.id)) return { ...r, id: r.id + '?inline' };
  },
};
