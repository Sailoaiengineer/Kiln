// Channel settings popover for the channel header: name and topic, people, and leave.
// What each person sees comes from permissions.js, which mirrors the server; the server still makes the decision.
import './channel-admin.css';
import { icon } from '../icons.js';
import { esc } from './format.js';
import { canEditChannel, canManageMembers, canLeaveChannel, addablePeople } from './permissions.js';

const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/; // same rule as the create form in sidebar.js

// host: the channel view element (position: relative). The trigger button is rendered by messages.js and
// finds this menu through toggle(), isOpen() and the data-act="ch-menu" attribute.
export function mountChannelMenu(host, store, { users = {}, meId, getRole = () => undefined } = {}) {
  const pop = document.createElement('div');
  pop.className = 'ch-settings';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Channel settings');
  host.append(pop);

  let open = false;
  let shownId = null; // the channel the panel was opened for: switching channels closes it
  let mode = 'menu'; // menu | edit | people | leave
  let error = '';
  let draft = null; // the edit form's typed values, kept across re-renders
  const who = (id) => users[id]?.name ?? 'Former member';
  const current = () => store.state.channels.find((c) => c.id === store.state.activeId);
  const trigger = () => host.querySelector('[data-act="ch-menu"]');

  function body(c) {
    const role = getRole();
    const err = error ? `<p class="ch-pop-err" role="alert">${esc(error)}</p>` : '';
    const head = `<div class="ch-pop-h"><h3>#${esc(c.name)}</h3><button type="button" class="icon-btn" data-act="pop-close" aria-label="Close channel settings" title="Close">${icon('x', 14)}</button></div>`;
    if (mode === 'edit') {
      return `${head}<form class="ch-pop-form" data-act="edit-form" novalidate>
        <label class="field"><span>Channel name</span><input class="input" name="name" maxlength="32" value="${esc(draft.name)}" autocomplete="off" spellcheck="false" required></label>
        <label class="field"><span>Topic</span><input class="input" name="topic" maxlength="250" value="${esc(draft.topic)}" autocomplete="off"></label>
        ${err}
        <div class="ch-pop-foot"><button class="btn ghost" type="button" data-act="pop-back">Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`;
    }
    if (mode === 'people') {
      const manage = canManageMembers(c, meId, role);
      const rows = c.memberIds.map((id) => `<li class="ch-pop-person"><span class="av sm" style="background:${esc(users[id]?.color ?? '#64748B')}" aria-hidden="true"></span><span class="grow">${esc(who(id))}${id === meId ? ' <span class="faint">(you)</span>' : ''}</span>${manage ? `<button type="button" class="icon-btn" data-act="pop-remove" data-id="${esc(id)}" aria-label="Remove ${esc(who(id))} from channel" title="Remove from channel">${icon('user-minus', 14)}</button>` : ''}</li>`).join('');
      const addable = manage ? addablePeople(users, c) : [];
      const add = addable.length
        ? `<form class="ch-pop-add" data-act="add-form"><label class="field"><span>Add a project member</span><select class="input" name="userId">${addable.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><div class="ch-pop-foot"><button class="btn primary" type="submit">Add</button></div></form>`
        : manage ? '<p class="ch-pop-note">Everyone in the project is already in this channel.</p>' : '';
      return `${head}<p class="ch-pop-section">People · ${c.memberIds.length}</p><ul class="ch-pop-people">${rows}</ul>${add}${err}
        <div class="ch-pop-foot"><button class="btn ghost" type="button" data-act="pop-back">Back</button></div>`;
    }
    if (mode === 'leave') {
      return `${head}<p class="ch-pop-text">Leave #${esc(c.name)}? Private channels need an invitation to rejoin.</p>${err}
        <div class="ch-pop-foot"><button class="btn ghost" type="button" data-act="pop-back">Cancel</button><button class="btn danger" type="button" data-act="pop-leave-yes">Leave</button></div>`;
    }
    const items = [];
    if (canEditChannel(c, meId, role)) items.push(['edit', 'pencil', 'Edit name and topic']);
    items.push(['people', 'users', `People · ${c.memberIds.length}`]);
    if (canLeaveChannel(c)) items.push(['leave', 'log-out', 'Leave channel']);
    return `${head}<ul class="ch-pop-list">${items.map(([act, ic, label]) => `<li><button type="button" class="ch-pop-item${act === 'leave' ? ' danger' : ''}" data-act="pop-${act}">${icon(ic, 14)}<span>${esc(label)}</span></button></li>`).join('')}</ul>${err}`;
  }

  function render() {
    const c = open ? current() : null;
    if (open && (!c || c.id !== shownId)) { open = false; error = ''; mode = 'menu'; draft = null; }
    trigger()?.setAttribute('aria-expanded', String(open));
    pop.hidden = !open;
    if (open) pop.innerHTML = body(current());
    else pop.innerHTML = '';
  }

  function close(focusTrigger = true) {
    open = false; mode = 'menu'; error = ''; draft = null;
    render();
    if (focusTrigger) trigger()?.focus();
  }

  function show(nextMode) {
    mode = nextMode;
    error = '';
    render();
    pop.querySelector('[name=name], select, .ch-pop-item, [data-act="pop-remove"], [data-act="pop-back"]')?.focus();
  }

  function toggle() {
    if (open) { close(); return; }
    const c = current();
    if (!c || c.kind !== 'channel') return;
    open = true; shownId = c.id; mode = 'menu'; error = '';
    render();
    pop.querySelector('.ch-pop-item, [data-act="pop-close"]')?.focus();
  }

  // Runs a store action; on failure the message shows in the panel.
  async function act(fn, onDone) {
    try {
      await fn();
      onDone?.();
    } catch (e) {
      error = e.message;
      render();
    }
  }

  pop.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const c = current();
    if (!c) return;
    const a = b.dataset.act;
    if (a === 'pop-close') close();
    else if (a === 'pop-back') show('menu');
    else if (a === 'pop-edit') { draft = { name: c.name, topic: c.topic }; show('edit'); }
    else if (a === 'pop-people') show('people');
    else if (a === 'pop-leave') {
      if (c.isPrivate) show('leave');
      else leave(c);
    } else if (a === 'pop-leave-yes') leave(c);
    else if (a === 'pop-remove') act(() => store.removeMember(c.id, b.dataset.id), () => render());
  });

  pop.addEventListener('submit', (e) => {
    e.preventDefault();
    const c = current();
    if (!c) return;
    const form = e.target;
    if (form.dataset.act === 'add-form') {
      act(() => store.addMember(c.id, form.elements.userId.value), () => render());
      return;
    }
    if (form.dataset.act !== 'edit-form') return;
    const name = draft.name.trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-');
    const topic = draft.topic.trim();
    if (!SLUG.test(name)) { error = 'Use lowercase letters, numbers and dashes. Start with a letter or number; 32 characters at most.'; render(); pop.querySelector('[name=name]')?.focus(); return; }
    const patch = {};
    if (name !== c.name) patch.name = name;
    if (topic !== c.topic) patch.topic = topic;
    if (!Object.keys(patch).length) { show('menu'); return; }
    act(() => store.updateChannel(c.id, patch), () => { mode = 'menu'; error = ''; draft = null; render(); });
  });

  function leave(c) {
    act(() => store.leave(c.id), () => {
      close(false);
      const next = store.state.channels.find((x) => x.name === 'general') ?? store.state.channels[0];
      if (next) store.select(next.id).catch(() => {});
    });
  }

  pop.addEventListener('input', (e) => {
    if (e.target.closest('[data-act="edit-form"]') && draft) draft[e.target.name] = e.target.value;
  });

  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });

  const off = store.subscribe((reason) => {
    if (!open || mode === 'edit') return; // never redraw a form the user is typing in
    if (reason === 'channels' || reason === 'active' || reason === 'project') render();
  });

  return {
    toggle,
    isOpen: () => open,
    dispose() { off(); pop.remove(); },
  };
}
