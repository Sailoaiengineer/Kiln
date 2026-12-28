// Auto-update state for the packaged app, on electron-updater. The updater object is passed in, so tests use a fake.
// A background check only logs its failure (offline is normal). A check or download the user asked for ends in 'error'.
const FIRST_CHECK_MS = 10e3;
const CHECK_EVERY_MS = 4 * 60 * 60e3;
const IDLE = { status: 'idle', version: null, percent: null, message: null };

// AppImage is the only Linux package that updates itself: deb and other installs point to the download page instead.
export function createUpdater({ updater, packaged, platform, appImage, log = () => {}, notify = () => {} }) {
  const enabled = packaged && (platform !== 'linux' || !!appImage);
  let state = IDLE;
  let started = false;
  const set = (patch) => {
    state = { ...state, ...patch };
    notify(state);
  };
  const busy = () => state.status === 'downloading' || state.status === 'ready';

  Object.assign(updater, { autoDownload: false, autoInstallOnAppQuit: true, allowDowngrade: false, allowPrerelease: false });
  updater.on('update-available', (info) => {
    if (!busy()) set({ status: 'available', version: info.version, percent: null, message: null });
  });
  updater.on('update-not-available', () => {
    if (!busy()) set(IDLE);
  });
  updater.on('download-progress', (progress) => set({ status: 'downloading', percent: Math.round(progress.percent), message: null }));
  updater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version, percent: 100, message: null }));
  updater.on('error', (err) => log('update:', err?.message));

  async function check({ manual = false } = {}) {
    if (!enabled || busy()) return state;
    try {
      await updater.checkForUpdates();
    } catch (err) {
      if (manual) set({ status: 'error', version: null, percent: null, message: err.message });
    }
    return state;
  }

  // Retrying a failed download keeps the version it was for; a failed check has none.
  async function download() {
    if (state.status === 'error' && !state.version) return check({ manual: true });
    if (!(state.status === 'available' || (state.status === 'error' && state.version))) return state;
    set({ status: 'downloading', percent: 0, message: null });
    try {
      await updater.downloadUpdate();
    } catch (err) {
      set({ status: 'error', percent: null, message: err.message });
    }
    return state;
  }

  // The caller has closed the local server first: the installer kills Kiln if it is still running.
  function install() {
    if (state.status !== 'ready') return false;
    updater.quitAndInstall();
    return true;
  }

  function start() {
    if (!enabled || started) return;
    started = true;
    setTimeout(check, FIRST_CHECK_MS);
    setInterval(check, CHECK_EVERY_MS);
  }

  return {
    enabled,
    get state() {
      return state;
    },
    start,
    check,
    download,
    install,
  };
}
