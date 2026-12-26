// Welcome page (route #hub): title block, Start and Recent, Walkthroughs with progress,
// and the "Show welcome page on startup" checkbox. main.js passes the data in; this file only builds markup.
import { icon } from '../icons.js';

const SHOW_KEY = 'kiln.welcomeOnStartup';
// Default on, as in VS Code. Only an explicit '0' turns it off.
export function showOnStartup(ls = globalThis.localStorage) { return ls?.getItem(SHOW_KEY) !== '0'; }
export function setShowOnStartup(on, ls = globalThis.localStorage) { ls?.setItem(SHOW_KEY, on ? '1' : '0'); }

// Walkthrough steps. `done` says which ones the app has seen happen; `act` runs a data-act, `cmd` a command.
export const WALKTHROUGH = [
  { id: 'project', title: 'Create a project', text: 'A project holds the files you edit. You can invite people to it later.', act: 'new-project' },
  { id: 'file', title: 'Open or create a file', text: 'New File makes an Untitled file. Save asks for its name.', cmd: 'workbench.action.files.newFile' },
  { id: 'team', title: 'Invite people', text: 'Create a project first if you are in Personal, then use Share to make an invite link.', act: 'share' },
];
export function walkthroughProgress(done = {}) {
  const items = WALKTHROUGH.map((s) => ({ ...s, done: !!done[s.id] }));
  const count = items.filter((s) => s.done).length;
  return { items, count, total: items.length, pct: Math.round((count / items.length) * 100) };
}

// ctx: { mark (brand HTML), projects (already sorted), activity, mates, cur, done, currentId, showOn, personal, esc, av, userOf, label }
export function welcomeHtml(ctx) {
  const { mark, projects, activity, mates, cur, currentId, esc, av, userOf, label } = ctx;
  const walk = walkthroughProgress(ctx.done);
  const on = ctx.showOn ?? showOnStartup();
  const personal = !!ctx.personal;
  const startLink = (attrs, ic, text) => `<li><button class="wel-link" ${attrs}>${icon(ic, 14)} ${text}</button></li>`;
  const recent = projects.length
    ? `<ul class="wel-list">${projects.map((p) => `<li><button class="wel-link ${p.id === currentId ? 'cur' : ''}" data-act="open-project" data-id="${esc(p.id)}" aria-label="Open ${esc(label(p))}"${p.id === currentId ? ' aria-current="true"' : ''}>${icon(p.personal ? 'user' : p.icon || 'code-xml', 14)} <span class="wel-name">${esc(label(p))}</span><span class="faint">${esc(p.role ?? '')} · ${p.online ?? 0} online${p.id === currentId ? ' · current' : ''}</span></button></li>`).join('')}</ul>`
    : '<p class="muted wel-empty">No projects yet. Create one, or open an invite link from someone who already has a project.</p>';
  const matesEmpty = personal
    ? '<p class="muted">Personal is only for you. Create a project, then use Share to invite people.</p>'
    : '<p class="muted">No one else is in this project yet. Use Share to make an invite link.</p>';
  return `<div class="page-editor">
    <div class="tab-head">${icon('house', 14)}<span>Welcome</span></div>
    <div class="page welcome"><div class="page-in">
      <header class="wel-hero">${mark}<div><h1 class="wel-title">Kiln</h1><p class="wel-sub">Open a file, folder, or project to start editing.</p></div></header>
      <div class="wel-cols">
        <div class="wel-main">
          <section class="wel-col" aria-labelledby="wel-start">
            <h2 class="wel-h" id="wel-start">Start</h2>
            <ul class="wel-list">
              ${startLink('data-cmd="workbench.action.files.newFile"', 'file-plus', 'New File...')}
              ${startLink('data-cmd="workbench.action.files.openFile"', 'file', 'Open File...')}
              ${startLink('data-cmd="workbench.action.files.openFolder"', 'folder-open', 'Open Folder...')}
              ${startLink('data-act="gh-import"', 'git-branch', 'Import from GitHub...')}
              ${startLink('data-act="new-project"', 'plus', 'New Project...')}
              ${startLink('data-act="open-invite"', 'link', 'Open invite link...')}
            </ul>
          </section>
          <section class="wel-col" aria-labelledby="wel-recent">
            <h2 class="wel-h" id="wel-recent">Recent</h2>
            ${recent}
          </section>
        </div>
        <section class="wel-col" aria-labelledby="wel-walk">
          <h2 class="wel-h" id="wel-walk">Walkthroughs</h2>
          <div class="wel-card-prog">
            <div class="wel-card-t">Get started with Kiln</div>
            <div class="wel-bar" role="progressbar" aria-label="Walkthrough progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${walk.pct}"><span style="width:${walk.pct}%"></span></div>
            <div class="faint">${walk.count} of ${walk.total} completed</div>
          </div>
          <ul class="wel-list">
            ${walk.items.map((s) => `<li><button class="wel-walk ${s.done ? 'done' : ''}" ${s.cmd ? `data-cmd="${s.cmd}"` : `data-act="${s.act}"`}>${icon(s.done ? 'circle-check' : 'circle-outline', 16)}<span><span class="wel-walk-t">${esc(s.title)}</span><span class="wel-walk-d">${esc(s.text)}</span></span></button></li>`).join('')}
          </ul>
        </section>
      </div>
      ${cur ? `<div class="wel-cols wel-lower">
        <section class="wel-col" aria-labelledby="wel-act"><h2 class="wel-h" id="wel-act">Recent activity · ${esc(label(cur))}</h2>
          ${activity.length ? `<div class="wel-rows">${activity.map((a) => `<div class="wel-row">${av(a.who, 'sm', false)}<div class="grow"><div><b class="wel-b">${esc(userOf(a.who).name)}</b> ${esc(a.text)}</div><div class="faint">${esc(a.time)}${a.sub ? ` · ${esc(a.sub)}` : ''}</div></div></div>`).join('')}</div>` : '<p class="muted">Nothing yet.</p>'}
        </section>
        <section class="wel-col" aria-labelledby="wel-mates"><h2 class="wel-h" id="wel-mates">People · ${mates.filter((u) => u.online).length} online</h2>
          ${mates.length ? `<div class="wel-rows">${mates.map((u) => `<div class="wel-row">${av(u.id, 'sm')}<div class="grow"><div>${esc(u.name)}</div><div class="faint">${esc(u.title || u.role)}</div></div></div>`).join('')}</div>` : matesEmpty}
        </section>
      </div>` : ''}
      <footer class="wel-foot"><label><input type="checkbox" id="wel-show"${on ? ' checked' : ''}> Show welcome page on startup</label></footer>
    </div></div></div>`;
}

// Call after the markup is in the page: the checkbox saves to localStorage at once.
export function bindWelcome(root) {
  root.querySelector('#wel-show')?.addEventListener('change', (e) => setShowOnStartup(e.target.checked));
}
