// Format Document for the languages the server has a formatter for (server/modules/run/format.js). Monaco's own formatters
// cover TypeScript, JavaScript, JSON, CSS and HTML, so they are not listed here.
import { post } from '../api.js';

// Monaco language id -> server language id.
export const FORMAT_LANGUAGES = { go: 'go', dart: 'dart', swift: 'swift', elixir: 'elixir', zig: 'zig', crystal: 'crystal', nim: 'nim' };

// One provider per language. Monaco matches providers by language id, so an id with no grammar yet is harmless.
// Errors (for example a file that does not parse) reject, and Monaco logs them; the document is left unchanged.
export function registerFormatters(monaco, projectId) {
  for (const [monacoId, language] of Object.entries(FORMAT_LANGUAGES)) {
    monaco.languages.registerDocumentFormattingEditProvider(monacoId, {
      async provideDocumentFormattingEdits(model) {
        const r = await post(`/api/projects/${projectId()}/format`, { language, path: model.uri.path.slice(1), text: model.getValue() });
        return [{ range: model.getFullModelRange(), text: r.text }];
      },
    });
  }
}
