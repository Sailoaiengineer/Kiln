// Server picker: lists "This computer" and saved team servers. All decisions and validation happen in main.js.
const api = window.kilnPicker;
const $ = (id) => document.getElementById(id);
let busy = false;

function setError(el, msg) {
  el.textContent = msg ?? '';
  el.hidden = !msg;
}

function render(s) {
  $('local-badge').hidden = !(s.hasChoice && s.mode === 'local');
  $('empty').hidden = s.servers.length > 0;
  const list = $('servers');
  list.replaceChildren();
  for (const srv of s.servers) {
    const li = document.createElement('li');
    li.className = 'server-row';

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'server';
    const name = document.createElement('span');
    name.className = 'server-name';
    name.textContent = srv.name;
    const url = document.createElement('span');
    url.className = 'server-url';
    url.textContent = srv.url;
    open.append(name, url);
    if (s.hasChoice && s.mode === 'remote' && s.activeServer === srv.url) {
      const badge = document.createElement('span');
      badge.className = 'badge accent';
      badge.textContent = 'Current';
      open.append(badge);
    }
    open.addEventListener('click', () => run(() => api.useServer(srv.url, srv.name), $('page-error')));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${srv.name}`);
    remove.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try {
        const r = await api.removeServer(srv.url);
        if (r.ok) render(r.settings);
        else setError($('page-error'), r.error);
      } catch (err) {
        setError($('page-error'), err.message);
      } finally {
        busy = false;
      }
    });

    li.append(open, remove);
    list.append(li);
  }
}

// Runs a connect action; main loads the chosen target into the app window and closes this picker on success.
async function run(action, errEl) {
  if (busy) return;
  busy = true;
  setError(errEl, '');
  try {
    const r = await action();
    if (r && r.ok === false) setError(errEl, r.error);
  } catch (err) {
    setError(errEl, err.message);
  } finally {
    busy = false;
  }
}

$('use-local').addEventListener('click', () => run(() => api.useLocal(), $('page-error')));

$('add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const url = form.elements.url;
  const name = form.elements.name.value.trim();
  const value = url.value.trim();
  setError($('form-error'), '');
  url.removeAttribute('aria-invalid');
  if (!value) {
    setError($('form-error'), 'Enter the server address, for example https://kiln.example.com.');
    url.setAttribute('aria-invalid', 'true');
    url.focus();
    return;
  }
  run(() => api.useServer(value, name), $('form-error')).then(() => {
    if (!$('form-error').hidden) {
      url.setAttribute('aria-invalid', 'true');
      url.focus();
    }
  });
});

if (!api) {
  setError($('page-error'), 'The picker could not reach the app. Restart Kiln.');
} else {
  api.getSettings().then(render, (err) => setError($('page-error'), err.message));
}
