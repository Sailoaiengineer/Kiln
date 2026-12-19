import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';

const ANT = 'sk-ant-api03-Ab3dEf7hIj1kLm9nOp2q';
const MODEL = 'claude-sonnet-5-5';

function claudeSse(text, inTok = 500, outTok = 150) {
  const enc = new TextEncoder();
  const frames = [
    `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: inTok } } })}

`,
    `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}

`,
    `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: outTok } })}

`,
    `data: ${JSON.stringify({ type: "message_stop" })}

`,
  ];
  const body = new ReadableStream({
    start(ctrl) {
      for (const f of frames) ctrl.enqueue(enc.encode(f));
      ctrl.close();
    },
  });
  return { ok: true, status: 200, body };
}

function makeEditReply(path, search, replace) {
  return [
    'Updated the file as requested.',
    '```edit path=' + path,
    '<<<<<<< SEARCH',
    search,
    '=======',
    replace,
    '>>>>>>> REPLACE',
    '```',
  ].join('\n');
}

async function waitJob(api, projectId, jobId, token, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await api('GET', `/api/projects/${projectId}/ai/jobs/${jobId}`, undefined, token);
    if (r.data && !['queued', 'running'].includes(r.data.status)) return r.data;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function setup(fetchImpl) {
  const t = await boot();
  if (fetchImpl) t.ctx.fetch = fetchImpl;
  const db = t.ctx.db;
  const owner = makeUser(db, 'Alex');
  const editor = makeUser(db, 'Jamie');
  const viewer = makeUser(db, 'Morgan');
  const pid = makeProject(db, owner.user.id);
  addMember(db, pid, editor.user.id, 'Editor');
  addMember(db, pid, viewer.user.id, 'Viewer');
  await t.ctx.services.sync.writeFile(pid, 'src/main.js', 'const x = 1;\nconsole.log(x);\n');
  const key = (await t.api('POST', '/api/ai/keys', { provider: 'anthropic', label: 'Team key', key: ANT }, owner.token)).data;
  const gr = (await t.api('POST', '/api/ai/grants', { keyId: key.id, userId: editor.user.id, monthlyCapUsd: 10 }, owner.token)).data;
  await t.api('POST', `/api/ai/grants/${gr.id}/accept`, undefined, editor.token);
  return { t, db, api: t.api, pid, owner, editor, viewer, key, grantId: gr.id, close: t.close };
}

test('opt-in settings: disabled by default, Admin+ can toggle, Editor/Viewer cannot', async () => {
  const s = await setup();
  try {
    const initial = await s.api('GET', `/api/projects/${s.pid}/ai/settings`, undefined, s.viewer.token);
    assert.equal(initial.status, 200);
    assert.equal(initial.data.allowBackgroundJobs, false);
    assert.equal(initial.data.allowAutoApply, false);

    // Editor cannot toggle settings
    const denyEdit = await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, { allowBackgroundJobs: true }, s.editor.token);
    assert.equal(denyEdit.status, 403);

    // Queuing fails while disabled
    const blocked = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Change x to 2',
    }, s.editor.token);
    assert.equal(blocked.status, 403);

    // Owner enables background jobs (propose only)
    const ok = await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, {
      allowBackgroundJobs: true, allowAutoApply: false, maxJobCostUsd: 2.5, maxConcurrentJobs: 2,
    }, s.owner.token);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.allowBackgroundJobs, true);
    assert.equal(ok.data.allowAutoApply, false);
    assert.equal(ok.data.maxJobCostUsd, 2.5);

    // Viewer still cannot queue jobs
    const viewerDeny = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Change x to 2',
    }, s.viewer.token);
    assert.equal(viewerDeny.status, 403);

    // auto_apply rejected when allowAutoApply is false
    const autoDeny = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Change x to 2', applyMode: 'auto_apply',
    }, s.editor.token);
    assert.equal(autoDeny.status, 403);
  } finally { await s.close(); }
});

test('propose mode (default): stages diffs without mutating files, then /apply writes with Version History snapshots', async () => {
  const reply = makeEditReply('src/main.js', 'const x = 1;', 'const x = 42;');
  const s = await setup(async () => claudeSse(reply));
  try {
    await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, { allowBackgroundJobs: true }, s.owner.token);
    const created = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Update x to 42',
    }, s.editor.token);
    assert.equal(created.status, 200);
    assert.equal(created.data.applyMode, 'propose');

    const done = await waitJob(s.api, s.pid, created.data.id, s.editor.token);
    assert.equal(done.status, 'completed');
    assert.equal(done.changes.length, 1);
    assert.equal(done.changes[0].status, 'proposed');

    // File must NOT have been mutated yet
    const beforeFiles = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(beforeFiles.get('src/main.js'), 'const x = 1;\nconsole.log(x);\n');

    // Editor applies staged edits
    const applied = await s.api('POST', `/api/projects/${s.pid}/ai/jobs/${done.id}/apply`, undefined, s.editor.token);
    assert.equal(applied.status, 200);
    assert.equal(applied.data.changes[0].status, 'applied');
    assert.ok(applied.data.changes[0].beforeVersionId);
    assert.ok(applied.data.changes[0].afterVersionId);

    const afterFiles = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(afterFiles.get('src/main.js'), 'const x = 42;\nconsole.log(x);\n');
  } finally { await s.close(); }
});

test('auto_apply mode: edits files unattended with pre/post snapshots and one-click /revert restores both edited and created files', async () => {
  const reply = [
    makeEditReply('src/main.js', 'const x = 1;', 'const x = 99;'),
    '```edit path=src/helper.js',
    '<<<<<<< SEARCH',
    '=======',
    'export const ok = true;',
    '>>>>>>> REPLACE',
    '```',
  ].join('\n');
  const s = await setup(async () => claudeSse(reply));
  try {
    await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, { allowBackgroundJobs: true, allowAutoApply: true }, s.owner.token);
    const created = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Change x to 99 and add helper', applyMode: 'auto_apply',
    }, s.owner.token);
    assert.equal(created.status, 200);

    const done = await waitJob(s.api, s.pid, created.data.id, s.owner.token);
    assert.equal(done.status, 'completed');
    assert.equal(done.changes.filter((c) => c.status === 'applied').length, 2);

    const filesAfter = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(filesAfter.get('src/main.js'), 'const x = 99;\nconsole.log(x);\n');
    assert.equal(filesAfter.get('src/helper.js'), 'export const ok = true;');

    // Version History has pre/post snapshots tagged with the job ID
    const hist = await s.api('GET', `/api/projects/${s.pid}/history?path=src/main.js`, undefined, s.owner.token);
    assert.ok(hist.data.versions.length >= 2);
    assert.ok(hist.data.versions.some((v) => v.authors.some((a) => a.name.includes(done.id))));

    // One-click revert restores src/main.js and deletes newly created src/helper.js
    const rev = await s.api('POST', `/api/projects/${s.pid}/ai/jobs/${done.id}/revert`, undefined, s.owner.token);
    assert.equal(rev.status, 200);
    const filesReverted = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(filesReverted.get('src/main.js'), 'const x = 1;\nconsole.log(x);\n');
    assert.equal(filesReverted.has('src/helper.js'), false);
  } finally { await s.close(); }
});

test('guardrails: per-job cost cap, illegal paths rejected, mid-flight role/grant revocation aborts writes, and cancel aborts stream', async () => {
  let releaseProvider;
  let aborted = false;
  const reply = [
    makeEditReply('../escape.js', '', 'pwned'),
    makeEditReply('.git/config', '', 'pwned'),
    makeEditReply('src/main.js', 'const x = 1;', 'const x = 7;'),
  ].join('\n\n');

  let mode = 'normal';
  const s = await setup(async (_url, init) => {
    if (mode === 'hold') {
      await new Promise((resolve, reject) => {
        releaseProvider = resolve;
        init.signal?.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }, { once: true });
      });
    }
    return claudeSse(reply);
  });

  try {
    await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, {
      allowBackgroundJobs: true, allowAutoApply: true, maxJobCostUsd: 5, maxConcurrentJobs: 1,
    }, s.owner.token);

    // 1. Per-job cost cap ($0.01 is below worst-case reservation for 4096 output tokens on Sonnet)
    const capJob = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Tiny budget', maxCostUsd: 0.01,
    }, s.owner.token);
    const capDone = await waitJob(s.api, s.pid, capJob.data.id, s.owner.token);
    assert.equal(capDone.status, 'failed');
    assert.match(capDone.error, /Per-job cost cap/);

    // 2. Illegal paths (../escape.js, .git/config) are rejected while valid path applies
    const pathJob = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Test paths', applyMode: 'auto_apply',
    }, s.owner.token);
    const pathDone = await waitJob(s.api, s.pid, pathJob.data.id, s.owner.token);
    assert.equal(pathDone.status, 'completed');
    const files1 = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(files1.has('../escape.js'), false);
    assert.equal(files1.has('.git/config'), false);
    assert.equal(files1.get('src/main.js'), 'const x = 7;\nconsole.log(x);\n');
    await s.t.ctx.services.sync.writeFile(s.pid, 'src/main.js', 'const x = 1;\nconsole.log(x);\n');

    // 3. Cancel switch + concurrency cap (maxConcurrentJobs = 1)
    mode = 'hold';
    const slowJob = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Slow task', applyMode: 'auto_apply',
    }, s.owner.token);
    assert.equal(slowJob.status, 200);
    // Second concurrent job is rejected with 429
    const second = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Second task',
    }, s.owner.token);
    assert.equal(second.status, 429);

    // Cancel aborts in-flight fetch immediately
    const canceled = await s.api('POST', `/api/projects/${s.pid}/ai/jobs/${slowJob.data.id}/cancel`, undefined, s.owner.token);
    assert.equal(canceled.status, 200);
    assert.equal(canceled.data.status, 'canceled');
    const slowDone = await waitJob(s.api, s.pid, slowJob.data.id, s.owner.token);
    assert.equal(slowDone.status, 'canceled');
    assert.equal(aborted, true);

    // 4. Mid-flight grant revocation aborts before writing files
    const revJob = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL, prompt: 'Revoked mid-flight', applyMode: 'auto_apply',
    }, s.editor.token);
    assert.equal(revJob.status, 200);
    // Wait briefly so provider call is in-flight, then revoke editor's grant and release provider
    await new Promise((r) => setTimeout(r, 40));
    await s.api('DELETE', `/api/ai/grants/${s.grantId}`, undefined, s.owner.token);
    releaseProvider();
    const revDone = await waitJob(s.api, s.pid, revJob.data.id, s.owner.token);
    assert.equal(revDone.status, 'failed');
    assert.match(revDone.error, /revoked/i);
    const filesFinal = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(filesFinal.get('src/main.js'), 'const x = 1;\nconsole.log(x);\n');
  } finally { await s.close(); }
});

test('security hardening: files scope blocks out-of-scope edits, per-file discard/apply, and partial revert keeps failed entries applied', async () => {
  const reply = [
    makeEditReply('allowed.js', 'const x = 1;', 'const x = 2;'),
    makeEditReply('secret.js', 'const s = "keep";', 'const s = "pwned";'),
  ].join('\n');
  const s = await setup(async () => claudeSse(reply));
  try {
    await s.t.ctx.services.sync.writeFile(s.pid, 'allowed.js', 'const x = 1;\n');
    await s.t.ctx.services.sync.writeFile(s.pid, 'secret.js', 'const s = "keep";\n');
    await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, {
      allowBackgroundJobs: true, allowAutoApply: true,
    }, s.owner.token);

    // 1. Auto-apply with files scope: allowed.js writes, secret.js rejected
    const created = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL,
      prompt: 'Edit allowed.js', applyMode: 'auto_apply',
      files: ['allowed.js'],
    }, s.owner.token);
    assert.equal(created.status, 200);
    const done = await waitJob(s.api, s.pid, created.data.id, s.owner.token);
    assert.equal(done.status, 'completed');

    const allowedChange = done.changes.find((c) => c.path === 'allowed.js');
    const secretChange = done.changes.find((c) => c.path === 'secret.js');
    assert.equal(allowedChange.status, 'applied');
    assert.equal(allowedChange.added, 1);
    assert.equal(allowedChange.removed, 1);
    assert.equal(secretChange.status, 'failed');
    assert.match(secretChange.error, /outside the job file scope/i);

    const files = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(files.get('allowed.js'), 'const x = 2;\n');
    assert.equal(files.get('secret.js'), 'const s = "keep";\n');

    // 2. Partial revert: delete snapshot row so revert fails -> status stays 'applied'
    s.t.ctx.db.prepare('DELETE FROM history_versions WHERE id = ?').run(allowedChange.beforeVersionId);
    const rev = await s.api('POST', `/api/projects/${s.pid}/ai/jobs/${created.data.id}/revert`, {}, s.owner.token);
    assert.equal(rev.status, 200);
    assert.equal(rev.data.reverted[0].ok, false);
    const afterRev = await s.api('GET', `/api/projects/${s.pid}/ai/jobs/${created.data.id}`, undefined, s.owner.token);
    assert.equal(afterRev.data.changes.find((c) => c.path === 'allowed.js').status, 'applied');

    // 3. Propose mode per-file discard
    const pJob = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, {
      sourceId: s.key.id, model: MODEL,
      prompt: 'Propose edits', applyMode: 'propose',
    }, s.owner.token);
    const pDone = await waitJob(s.api, s.pid, pJob.data.id, s.owner.token);
    assert.equal(pDone.changes.find((c) => c.path === 'secret.js').status, 'proposed');
    const disc = await s.api('POST', `/api/projects/${s.pid}/ai/jobs/${pJob.data.id}/discard`, { paths: ['secret.js'] }, s.owner.token);
    assert.equal(disc.status, 200);
    assert.equal(disc.data.changes.find((c) => c.path === 'secret.js').status, 'discarded');
  } finally {
    await s.t.close();
  }
});

test('revert refuses to overwrite a file a teammate changed after the AI run', async () => {
  const s = await setup(async () => claudeSse(makeEditReply('src/main.js', 'const x = 1;', 'const x = 99;')));
  try {
    await s.api('PATCH', `/api/projects/${s.pid}/ai/settings`, { allowBackgroundJobs: true, allowAutoApply: true }, s.owner.token);
    const created = await s.api('POST', `/api/projects/${s.pid}/ai/jobs`, { sourceId: s.key.id, model: MODEL, prompt: 'x', applyMode: 'auto_apply' }, s.owner.token);
    const done = await waitJob(s.api, s.pid, created.data.id, s.owner.token);
    assert.equal(done.status, 'completed');
    const later = 'const x = 99;\nconsole.log(x);\n// teammate work\n';
    await s.t.ctx.services.sync.writeFile(s.pid, 'src/main.js', later);
    const rev = await s.api('POST', `/api/projects/${s.pid}/ai/jobs/${done.id}/revert`, {}, s.owner.token);
    assert.equal(rev.status, 200);
    assert.equal(rev.data.reverted[0].ok, false);
    assert.match(rev.data.reverted[0].error, /changed after/);
    assert.equal((await s.t.ctx.services.sync.getProjectFiles(s.pid)).get('src/main.js'), later);
    const job = (await s.api('GET', `/api/projects/${s.pid}/ai/jobs/${done.id}`, undefined, s.owner.token)).data;
    assert.equal(job.changes[0].status, 'applied');
  } finally { await s.close(); }
});
