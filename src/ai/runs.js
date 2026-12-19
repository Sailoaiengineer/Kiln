// Background AI Runs panel: queue unattended server-side AI edits, inspect diffs, apply/discard, or revert.
import './runs.css';
import { icon } from '../icons.js';
import { esc } from './markdown.js';
import { modelLabel } from './model-catalog.js';
import { fmtUsd, fmtRelTime, jobPill, upsertJob, validateRunInput } from './runs-model.js';

// Status codicon per run, like the VS Code task and testing trees.
function statusIcon(j, tone) {
  if (j.status === 'queued') return ['circle-outline', ''];
  if (j.status === 'running') return ['loading', 'spin'];
  if (j.status === 'failed') return ['error', ''];
  if (j.status === 'canceled') return ['circle-slash', ''];
  if (tone === 'warn') return ['warning', ''];
  if (tone === 'ok') return ['pass-filled', ''];
  return ['pass', ''];
}

export function mountBgRuns(host, ctx) {
  let c = { ...ctx };
  let settings = null;
  let jobs = Array.isArray(c.jobs) ? [...c.jobs] : [];
  let expandedId = null;
  let openDiffKey = null;
  let mode = 'propose';
  let promptText = '';
  let maxCostUsd = '1.00';
  let maxSteps = '10';
  let busy = false;
  let disposed = false;

  const root = document.createElement('section');
  root.className = 'runs-panel';
  root.setAttribute('aria-label', 'Background AI Runs');
  host.replaceChildren(root);

  const isAdmin = () => c.role === 'owner' || c.role === 'admin';
  const canEdit = () => isAdmin() || c.role === 'editor';
  const activeSource = () => c.sources.find((s) => s.id === c.sourceId) ?? c.sources[0] ?? null;
  const modelsForSource = () => {
    const s = activeSource();
    return s ? c.models.filter((m) => m.provider === s.provider) : [];
  };

  async function loadAll() {
    if (!c.projectId || disposed) return;
    try {
      const [st, list] = await Promise.all([
        c.api.get(`/api/projects/${encodeURIComponent(c.projectId)}/ai/settings`),
        c.api.get(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs`),
      ]);
      if (disposed) return;
      settings = st;
      if (Number(maxCostUsd) > st.maxJobCostUsd) maxCostUsd = st.maxJobCostUsd.toFixed(2);
      if (!st.allowAutoApply && mode === 'auto_apply') mode = 'propose';
      jobs = Array.isArray(list) ? list : [];
      c.onJobsSync?.(jobs);
      render();
    } catch (e) {
      if (!disposed) c.toast?.(e.message || 'Could not load background runs', 'triangle-alert');
    }
  }

  async function loadDetail(jobId) {
    if (!c.projectId || !jobId || disposed) return;
    try {
      const detail = await c.api.get(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs/${encodeURIComponent(jobId)}`);
      if (disposed) return;
      jobs = upsertJob(jobs, detail);
      c.onJobsSync?.(jobs);
      render();
    } catch (e) {
      if (!disposed) c.toast?.(e.message || 'Could not load run details', 'triangle-alert');
    }
  }

  function renderDiffBlocks(blocks) {
    if (!Array.isArray(blocks) || !blocks.length) return '';
    return `<div class="run-diff">${blocks.map((b) => {
      const del = b.search ? b.search.split('\n').map((l) => `<span class="d-del">- ${esc(l)}</span>`).join('') : '';
      const add = b.replace ? b.replace.split('\n').map((l) => `<span class="d-add">+ ${esc(l)}</span>`).join('') : '';
      return del + add;
    }).join('')}</div>`;
  }

  function renderDetail(j) {
    const changes = Array.isArray(j.changes) ? j.changes : null;
    const hasProposed = changes?.some((x) => x.status === 'proposed');
    const hasApplied = changes?.some((x) => x.status === 'applied');
    return `<div class="run-detail">
      <div class="run-summary">
        <span>By <b>${esc(j.userName || 'Member')}</b></span>
        <span>${j.applyMode === 'auto_apply' ? 'Auto-apply' : 'Propose diffs'}</span>
        <span>${j.stepsRun}/${j.maxSteps} steps</span>
        <span>${fmtUsd(j.costUsd)} / ${fmtUsd(j.maxCostUsd)}</span>
        <span class="mono">${esc(j.id)}</span>
      </div>
      ${j.error ? `<div class="run-err">${esc(j.error)}</div>` : ''}
      ${changes === null ? `<div class="muted run-note">Loading changes…</div>` : (
        changes.length ? `<div class="run-files">${changes.map((ch) => {
          const dKey = `${j.id}:${ch.path}`;
          const showDiff = openDiffKey === dKey;
          return `<div>
            <div class="run-file">
              <button type="button" class="run-file-path" data-act="toggle-diff" data-id="${esc(j.id)}" data-path="${esc(ch.path)}" title="Toggle diff preview">${esc(ch.path)}</button>
              <span class="run-delta"><span class="add">+${ch.added || 0}</span><span class="del">-${ch.removed || 0}</span></span>
              <span class="run-pill ${ch.status === 'applied' ? 'ok' : ch.status === 'proposed' ? 'warn' : ch.status === 'failed' ? 'danger' : ''}">${esc(ch.status)}</span>
              ${ch.status === 'proposed' && canEdit() ? `
                <button type="button" class="run-btn" data-act="apply-one" data-id="${esc(j.id)}" data-path="${esc(ch.path)}">Apply</button>
                <button type="button" class="run-btn" data-act="discard-one" data-id="${esc(j.id)}" data-path="${esc(ch.path)}">Discard</button>` : ''}
              <button type="button" class="icon-btn run-open" data-act="open-file" data-path="${esc(ch.path)}" title="Open in editor" aria-label="Open ${esc(ch.path)} in editor">${icon('external-link', 12)}</button>
            </div>
            ${showDiff ? renderDiffBlocks(ch.blocks) : ''}
          </div>`;
        }).join('')}</div>` : `<div class="muted run-note">No file edits in this run.</div>`
      )}
      <div class="run-acts">
        ${hasProposed && canEdit() ? `<button type="button" class="btn primary" data-act="apply-all" data-id="${esc(j.id)}">Apply all</button>` : ''}
        ${hasApplied && canEdit() ? `<button type="button" class="btn danger-ghost" data-act="revert-run" data-id="${esc(j.id)}">Revert run</button>` : ''}
      </div>
    </div>`;
  }

  function render() {
    if (disposed) return;
    const src = activeSource();
    const models = modelsForSource();
    const selectedModel = models.some((m) => m.id === c.model) ? c.model : (models[0]?.id ?? '');
    const enabled = !!settings?.allowBackgroundJobs;

    let topHtml = '';
    if (!settings) {
      topHtml = `<div class="runs-optin"><span class="muted">Loading project background-run settings…</span></div>`;
    } else if (!enabled) {
      topHtml = `<div class="runs-optin">
        <div class="runs-optin-row">
          <span class="run-strong">Background runs are off</span>
          ${isAdmin() ? `<button type="button" class="btn primary run-enable" data-act="enable-bg">Enable</button>` : ''}
        </div>
        <div class="muted run-note">${isAdmin()
          ? 'Allow Editors to queue server-side AI runs that continue even when their machine is off.'
          : 'Ask a project admin or owner to enable unattended background runs for this project.'}</div>
      </div>`;
    } else {
      topHtml = `${isAdmin() ? `<div class="runs-admin-bar">
        <label><input type="checkbox" data-act="toggle-auto" ${settings.allowAutoApply ? 'checked' : ''}> Allow Auto-apply</label>
        <span>Max ${fmtUsd(settings.maxJobCostUsd)} · ${settings.maxConcurrentJobs} active</span>
      </div>` : ''}
      <form class="runs-form" data-r="form">
        <textarea data-r="prompt" rows="3" placeholder="Describe code changes to run while you're away..." ${canEdit() ? '' : 'disabled'}>${esc(promptText)}</textarea>
        ${c.sources.length ? `<div class="runs-src-row">
          <select class="input" data-act="src" aria-label="AI key">${c.sources.map((s) => `<option value="${esc(s.id)}" ${s.id === src?.id ? 'selected' : ''}>${esc(s.label || s.provider)}</option>`).join('')}</select>
          <select class="input" data-act="model" aria-label="AI model">${models.map((m) => `<option value="${esc(m.id)}" ${m.id === selectedModel ? 'selected' : ''}>${esc(modelLabel(m.id))}</option>`).join('')}</select>
        </div>` : `<div class="muted run-note">No AI key connected. <a href="#prefs" data-tab="ai">Manage keys</a></div>`}
        <div class="runs-mode-seg" role="radiogroup" aria-label="Apply mode">
          <button type="button" data-act="mode" data-v="propose" class="${mode === 'propose' ? 'on' : ''}">Propose diffs</button>
          <button type="button" data-act="mode" data-v="auto_apply" class="${mode === 'auto_apply' ? 'on' : ''}" ${settings.allowAutoApply ? '' : 'disabled title="Project admin must enable Auto-apply"'}>Auto-apply</button>
        </div>
        ${mode === 'auto_apply' ? `<div class="runs-warn">Snapshots every touched file in History before writing.</div>` : ''}
        <div class="runs-guard">
          <label class="runs-field">Cap ($)<input class="cap" data-r="cap" type="number" step="0.10" min="0.01" max="${esc(String(settings.maxJobCostUsd))}" value="${esc(maxCostUsd)}" ${canEdit() ? '' : 'disabled'}></label>
          <label class="runs-field">Steps<input class="steps" data-r="steps" type="number" step="1" min="1" max="20" value="${esc(maxSteps)}" ${canEdit() ? '' : 'disabled'}></label>
          <button type="submit" class="btn primary" ${!canEdit() || busy || !c.sources.length ? 'disabled' : ''} ${!canEdit() ? 'title="Editor role required"' : ''}>${busy ? 'Queuing…' : 'Queue run'}</button>
        </div>
      </form>`;
    }

    const listHtml = jobs.length
      ? jobs.map((j) => {
          const pill = jobPill(j);
          const active = j.status === 'queued' || j.status === 'running';
          const open = expandedId === j.id;
          const [sIcon, sCls] = statusIcon(j, pill.tone);
          return `<div class="run-row${open ? ' open' : ''}">
            <div class="run-head" data-act="expand" data-id="${esc(j.id)}" role="button" tabindex="0" aria-expanded="${open}">
              <span class="run-status ${esc(pill.tone)}" title="${esc(pill.label)}">${icon(sIcon, 14, sCls)}</span>
              <span class="run-title" title="${esc(j.prompt)}">${esc(j.prompt)}</span>
              <span class="run-meta">
                <span class="run-label">${esc(pill.label)}</span>
                <span>${esc(fmtRelTime(j.finishedAt || j.createdAt))}</span>
                <span>${esc(fmtUsd(j.costUsd))}</span>
                ${active && canEdit() ? `<button type="button" class="run-btn" data-act="cancel" data-id="${esc(j.id)}" aria-label="Stop run">Stop</button>` : ''}
              </span>
            </div>
            ${open ? renderDetail(j) : ''}
          </div>`;
        }).join('')
      : `<div class="runs-empty">No background runs yet.<br>Queue a prompt above to let Kiln AI edit files on the server while you're away.</div>`;

    root.innerHTML = `${topHtml}<div class="runs-list" aria-label="Background runs">${listHtml}</div>`;
  }

  root.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.run-head')) { e.preventDefault(); e.target.click(); }
  });

  root.addEventListener('input', (e) => {
    const r = e.target.dataset?.r;
    if (r === 'prompt') promptText = e.target.value;
    if (r === 'cap') maxCostUsd = e.target.value;
    if (r === 'steps') maxSteps = e.target.value;
  });

  root.addEventListener('change', async (e) => {
    const act = e.target.dataset?.act;
    if (act === 'src') { c.onSourceChange?.(e.target.value); return; }
    if (act === 'model') { c.onModelChange?.(e.target.value); return; }
    if (act === 'toggle-auto' && settings) {
      try {
        settings = await c.api.patch(`/api/projects/${encodeURIComponent(c.projectId)}/ai/settings`, { allowAutoApply: e.target.checked });
        if (!settings.allowAutoApply && mode === 'auto_apply') mode = 'propose';
        render();
      } catch (err) {
        c.toast?.(err.message, 'triangle-alert');
        render();
      }
    }
  });

  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const src = activeSource();
    const models = modelsForSource();
    const selectedModel = models.some((m) => m.id === c.model) ? c.model : (models[0]?.id ?? '');
    const err = validateRunInput({
      prompt: promptText, sourceId: src?.id, model: selectedModel, mode,
      maxCostUsd: Number(maxCostUsd), maxSteps: Number(maxSteps), settings, canEdit: canEdit(),
    });
    if (err) { c.toast?.(err, 'info'); return; }
    busy = true;
    render();
    try {
      const created = await c.api.post(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs`, {
        sourceId: src.id,
        model: selectedModel,
        prompt: promptText.trim(),
        mode,
        maxCostUsd: Number(maxCostUsd),
        maxSteps: Number(maxSteps),
      });
      promptText = '';
      jobs = upsertJob(jobs, created);
      expandedId = created.id;
      c.onJobsSync?.(jobs);
      c.toast?.('Background run queued', 'sparkles');
    } catch (e2) {
      c.toast?.(e2.message || 'Could not queue run', 'triangle-alert');
    } finally {
      busy = false;
      render();
    }
  });

  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    const path = btn.dataset.path;
    if (act === 'cancel' || act === 'apply-one' || act === 'discard-one' || act === 'open-file' || act === 'toggle-diff') e.stopPropagation();

    if (act === 'mode') {
      if (btn.disabled) return;
      mode = btn.dataset.v;
      render();
      return;
    }
    if (act === 'enable-bg') {
      try {
        settings = await c.api.patch(`/api/projects/${encodeURIComponent(c.projectId)}/ai/settings`, { allowBackgroundJobs: true });
        render();
        c.toast?.('Background runs enabled for this project', 'check');
      } catch (err) { c.toast?.(err.message, 'triangle-alert'); }
      return;
    }
    if (act === 'expand') {
      expandedId = expandedId === id ? null : id;
      render();
      if (expandedId) loadDetail(expandedId);
      return;
    }
    if (act === 'toggle-diff') {
      const k = `${id}:${path}`;
      openDiffKey = openDiffKey === k ? null : k;
      render();
      return;
    }
    if (act === 'open-file') {
      c.openFile?.(path);
      return;
    }
    if (act === 'cancel') {
      try {
        const j = await c.api.post(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs/${encodeURIComponent(id)}/cancel`);
        jobs = upsertJob(jobs, j);
        c.onJobsSync?.(jobs);
        render();
      } catch (err) { c.toast?.(err.message, 'triangle-alert'); }
      return;
    }
    if (act === 'apply-all' || act === 'apply-one') {
      try {
        const body = act === 'apply-one' ? { paths: [path] } : {};
        const j = await c.api.post(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs/${encodeURIComponent(id)}/apply`, body);
        jobs = upsertJob(jobs, j);
        c.onJobsSync?.(jobs);
        c.toast?.(act === 'apply-one' ? `Applied ${path}` : 'Applied staged changes', 'check');
        render();
      } catch (err) { c.toast?.(err.message, 'triangle-alert'); }
      return;
    }
    if (act === 'discard-one') {
      try {
        const j = await c.api.post(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs/${encodeURIComponent(id)}/discard`, { paths: [path] });
        jobs = upsertJob(jobs, j);
        c.onJobsSync?.(jobs);
        render();
      } catch (err) { c.toast?.(err.message, 'triangle-alert'); }
      return;
    }
    if (act === 'revert-run') {
      try {
        const j = await c.api.post(`/api/projects/${encodeURIComponent(c.projectId)}/ai/jobs/${encodeURIComponent(id)}/revert`);
        jobs = upsertJob(jobs, j);
        c.onJobsSync?.(jobs);
        c.toast?.('Reverted background run from Version History', 'rotate-ccw');
        render();
      } catch (err) { c.toast?.(err.message, 'triangle-alert'); }
    }
  });

  render();
  loadAll();

  return {
    update(partial) {
      c = { ...c, ...partial };
      if (partial.jobs) jobs = [...partial.jobs];
      render();
    },
    onJobEvent(job) {
      if (!job || job.projectId !== c.projectId || disposed) return;
      jobs = upsertJob(jobs, job);
      if (expandedId === job.id && (job.status === 'completed' || job.status === 'failed' || job.status === 'canceled')) {
        loadDetail(job.id);
      } else {
        render();
      }
    },
    dispose() {
      disposed = true;
      root.remove();
    },
  };
}
