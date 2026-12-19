import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtUsd, jobPill, upsertJob, summarizeRuns, validateRunInput } from './runs-model.js';

test('fmtUsd formats dollars cleanly', () => {
  assert.equal(fmtUsd(0), '$0.00');
  assert.equal(fmtUsd(0.14), '$0.14');
  assert.equal(fmtUsd(1.5), '$1.50');
  assert.equal(fmtUsd(0.0025), '$0.0025');
});

test('jobPill maps status and staged/applied changes accurately', () => {
  assert.deepEqual(jobPill({ status: 'queued' }), { label: 'Queued', tone: 'neutral' });
  assert.deepEqual(jobPill({ status: 'running' }), { label: 'Running', tone: 'running' });
  assert.deepEqual(jobPill({ status: 'canceled' }), { label: 'Canceled', tone: 'danger' });
  assert.deepEqual(jobPill({ status: 'failed' }), { label: 'Failed', tone: 'danger' });
  assert.deepEqual(jobPill({ status: 'completed', applyMode: 'propose', changesCount: 2 }), { label: 'Needs review', tone: 'warn' });
  assert.deepEqual(jobPill({ status: 'completed', applyMode: 'auto_apply', changesCount: 2 }), { label: 'Applied', tone: 'ok' });
  assert.deepEqual(jobPill({ status: 'completed', changes: [{ status: 'applied' }] }), { label: 'Applied', tone: 'ok' });
  assert.deepEqual(jobPill({ status: 'completed', changes: [{ status: 'reverted' }] }), { label: 'Reverted', tone: 'neutral' });
  assert.deepEqual(jobPill({ status: 'completed', changes: [] }), { label: 'Done', tone: 'neutral' });
});

test('upsertJob inserts newest-first and preserves loaded detail when count matches', () => {
  const existing = [{ id: 'j1', createdAt: 100, status: 'completed', changesCount: 1, changes: [{ path: 'a.js', status: 'proposed' }] }];
  const next = upsertJob(existing, { id: 'j1', createdAt: 100, status: 'completed', changesCount: 1 });
  assert.equal(next[0].changes.length, 1);
  const withNew = upsertJob(next, { id: 'j2', createdAt: 200, status: 'running', changesCount: 0 });
  assert.deepEqual(withNew.map((j) => j.id), ['j2', 'j1']);
});

test('summarizeRuns drives status-bar pill and tab dot', () => {
  assert.deepEqual(summarizeRuns([], 0), { hasDot: false, pill: null });
  const running = summarizeRuns([{ id: 'j1', status: 'running', createdAt: 10 }], 0);
  assert.equal(running.hasDot, true);
  assert.equal(running.pill.kind, 'running');
  assert.equal(running.pill.text, 'BG Run · running');

  const ready = summarizeRuns([
    { id: 'j1', status: 'completed', applyMode: 'auto_apply', changesCount: 1, finishedAt: 500 },
    { id: 'j2', status: 'completed', applyMode: 'propose', changesCount: 2, finishedAt: 600 },
  ], 100);
  assert.equal(ready.hasDot, true);
  assert.equal(ready.pill.kind, 'ready');
  assert.equal(ready.pill.text, '2 BG runs ready');

  const seenAuto = summarizeRuns([
    { id: 'j1', status: 'completed', applyMode: 'auto_apply', changesCount: 1, finishedAt: 500 },
  ], 900);
  assert.equal(seenAuto.hasDot, false);
  assert.equal(seenAuto.pill, null);
});

test('validateRunInput enforces role, project opt-in, auto-apply gate, cap, and steps', () => {
  const settings = { allowBackgroundJobs: true, allowAutoApply: false, maxJobCostUsd: 2 };
  const base = { prompt: 'Add tests', sourceId: 's1', model: 'gpt-4o', mode: 'propose', maxCostUsd: 1, maxSteps: 10, settings, canEdit: true };
  assert.equal(validateRunInput(base), null);
  assert.match(validateRunInput({ ...base, canEdit: false }), /Editor role/);
  assert.match(validateRunInput({ ...base, mode: 'auto_apply' }), /Auto-apply/);
  assert.match(validateRunInput({ ...base, maxCostUsd: 5 }), /\$2\.00/);
  assert.match(validateRunInput({ ...base, maxSteps: 25 }), /1–20/);
  assert.match(validateRunInput({ ...base, settings: { ...settings, allowBackgroundJobs: false } }), /disabled/);
});
