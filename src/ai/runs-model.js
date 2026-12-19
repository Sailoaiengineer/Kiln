// Pure state & formatting helpers for Background AI Runs.

export function fmtUsd(n) {
  const v = Number(n) || 0;
  return '$' + (v < 0.01 && v > 0 ? v.toFixed(4) : v.toFixed(2));
}

export function fmtRelTime(ts, now = Date.now()) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}

// Derives the display pill { label, tone } for a background run.
export function jobPill(job) {
  if (!job) return { label: 'Unknown', tone: 'neutral' };
  const changes = Array.isArray(job.changes) ? job.changes : null;
  if (job.status === 'queued') return { label: 'Queued', tone: 'neutral' };
  if (job.status === 'running') return { label: 'Running', tone: 'running' };
  if (job.status === 'canceled') return { label: 'Canceled', tone: 'danger' };
  if (job.status === 'failed') return { label: 'Failed', tone: 'danger' };
  if (job.status === 'completed') {
    if (changes) {
      if (changes.some((c) => c.status === 'proposed')) return { label: 'Needs review', tone: 'warn' };
      if (changes.some((c) => c.status === 'applied')) return { label: 'Applied', tone: 'ok' };
      if (changes.length && changes.every((c) => c.status === 'reverted')) return { label: 'Reverted', tone: 'neutral' };
      if (changes.length && changes.every((c) => c.status === 'discarded')) return { label: 'Discarded', tone: 'neutral' };
      return { label: 'Done', tone: 'neutral' };
    }
    if (job.changesCount > 0) {
      return job.applyMode === 'propose'
        ? { label: 'Needs review', tone: 'warn' }
        : { label: 'Applied', tone: 'ok' };
    }
    return { label: 'Done', tone: 'neutral' };
  }
  return { label: String(job.status || 'Unknown'), tone: 'neutral' };
}

// Upserts a job summary/detail into a newest-first list, preserving detail fields when a WS summary arrives.
export function upsertJob(list, incoming) {
  const arr = Array.isArray(list) ? list : [];
  if (!incoming?.id) return arr;
  let found = false;
  const next = arr.map((j) => {
    if (j.id !== incoming.id) return j;
    found = true;
    const merged = { ...j, ...incoming };
    if (incoming.changes === undefined && j.changes !== undefined && j.changesCount === incoming.changesCount) {
      merged.changes = j.changes;
      merged.replyText = j.replyText;
    }
    return merged;
  });
  if (!found) next.unshift(incoming);
  next.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return next;
}

// Computes the bottom status-bar pill and the AI panel tab dot from the current project's jobs.
export function summarizeRuns(jobs, seenAt = 0) {
  const list = Array.isArray(jobs) ? jobs : [];
  let running = 0;
  let unreadFinished = 0;
  let needsReview = 0;
  for (const j of list) {
    if (j.status === 'queued' || j.status === 'running') {
      running += 1;
    } else if (j.status === 'completed' || j.status === 'failed' || j.status === 'canceled') {
      const doneAt = j.finishedAt || j.createdAt || 0;
      if (doneAt > seenAt) unreadFinished += 1;
      if (j.status === 'completed' && jobPill(j).tone === 'warn') needsReview += 1;
    }
  }
  const hasDot = running > 0 || unreadFinished > 0 || needsReview > 0;
  if (running > 0) {
    return {
      hasDot,
      pill: {
        kind: 'running',
        text: running === 1 ? 'BG Run · running' : `${running} BG runs · running`,
      },
    };
  }
  const readyCount = unreadFinished || needsReview;
  if (readyCount > 0) {
    return {
      hasDot,
      pill: {
        kind: 'ready',
        text: readyCount === 1 ? '1 BG run ready' : `${readyCount} BG runs ready`,
      },
    };
  }
  return { hasDot: false, pill: null };
}

export function validateRunInput({ prompt, sourceId, model, mode, maxCostUsd, maxSteps, settings, canEdit }) {
  if (!canEdit) return 'Editor role required';
  if (!settings?.allowBackgroundJobs) return 'Background runs are disabled for this project';
  if (!sourceId || !model) return 'Connect an AI key in Settings first';
  if (!String(prompt || '').trim()) return 'Enter a prompt describing the changes';
  if (mode === 'auto_apply' && !settings.allowAutoApply) return 'Auto-apply is disabled by project admins';
  const cost = Number(maxCostUsd);
  const cap = Number(settings.maxJobCostUsd) || 1;
  if (!Number.isFinite(cost) || cost < 0.01 || cost > cap) return `Cap must be between $0.01 and ${fmtUsd(cap)}`;
  const steps = Number(maxSteps);
  if (!Number.isInteger(steps) || steps < 1 || steps > 20) return 'Max steps must be 1–20';
  return null;
}
