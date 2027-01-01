// Format Document for the languages the server has a formatter for (server/modules/run/format.js). Monaco's own formatters
// cover TypeScript, JavaScript, JSON, CSS and HTML, so they are not listed here.
import { post } from '../api.js';
import { isUntitled } from './unsaved.js';

// Monaco language id -> server language id.
export const FORMAT_LANGUAGES = { go: 'go', dart: 'dart', swift: 'swift', elixir: 'elixir', zig: 'zig', crystal: 'crystal', nim: 'nim' };
// The extension the server's formatter accepts for each language (server/modules/run/format.js). Kept in step by format.test.js.
export const FORMAT_EXTENSION = { go: '.go', dart: '.dart', swift: '.swift', elixir: '.ex', zig: '.zig', crystal: '.cr', nim: '.nim' };

// The path the server checks. An unnamed tab has no extension, so it is checked as a file of its language (nothing is written).
export const formatPath = (path, language) => (isUntitled(path) ? path + FORMAT_EXTENSION[language] : path);

// One provider per language. Monaco matches providers by language id, so an id with no grammar yet is harmless.
// A failure (for example a file that does not parse) is passed to onError as one plain sentence, and the text is left unchanged.
// pathOf(model) -> its project path; the model's own URI is not it for a tab that is or was unnamed (src/editor.js).
export function registerFormatters(monaco, projectId, pathOf, onError = () => {}) {
  for (const [monacoId, language] of Object.entries(FORMAT_LANGUAGES)) {
    monaco.languages.registerDocumentFormattingEditProvider(monacoId, {
      async provideDocumentFormattingEdits(model) {
        try {
          const r = await post(`/api/projects/${projectId()}/format`, { language, path: formatPath(pathOf(model), language), text: model.getValue() });
          return [{ range: model.getFullModelRange(), text: r.text }];
        } catch (e) {
          onError(e.message);
          return [];
        }
      },
    });
  }
}
