// REST calls for file history (contract in docs/V3 brief T9/T10). `api` is { get, post } from src/api.js, or a fake in tests.

// Plain words for the errors the history routes can return.
export function historyErrorMessage(e) {
  if (e?.status === 404) return 'That version no longer exists.';
  if (e?.status === 403) return 'Your role in this project does not allow that.';
  if (e?.status === 401) return 'Your session ended. Sign in again.';
  if (e?.status === 409 || e?.status === 400) return e.message || 'That did not work.';
  if (e?.status) return e.message || `History request failed (${e.status}).`;
  return 'Could not reach the server. Check your connection and try again.';
}

export function createHistoryApi({ get, post }, projectId) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/history`;
  const vpath = (id) => `${base}/versions/${encodeURIComponent(id)}`;
  return {
    // Versions of one file, newest first. Unknown path gives an empty list.
    async list(path) {
      const r = await get(`${base}?path=${encodeURIComponent(path)}`);
      return Array.isArray(r?.versions) ? r.versions : [];
    },
    // Deleted files that still have history, newest deletion first.
    async deleted() {
      const r = await get(`${base}/deleted`);
      return Array.isArray(r?.files) ? r.files : [];
    },
    // Full content of one version; fetched when the user picks it.
    get: (id) => get(vpath(id)),
    // Returns { ok, path, savedVersionId }. savedVersionId is the version that holds the text the restore overwrote.
    restore: (id) => post(`${vpath(id)}/restore`, {}),
    // Undo is a restore of the version saved before the last restore. Without that id there is nothing to undo.
    undo(savedVersionId) {
      if (typeof savedVersionId !== 'string' || !savedVersionId) return Promise.reject(new Error('Nothing to undo.'));
      return post(`${vpath(savedVersionId)}/restore`, {});
    },
  };
}
