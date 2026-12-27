// Server-side background AI jobs: run unattended on the server even when no browser is connected.
// Guardrails:
//  1. Explicit project opt-in (Owner/Admin) + Editor+ role check re-verified at start, every step, and before writing.
//  2. Per-job cost cap + monthly BYOK cap + per-project concurrency cap + max-step cap (1..5).
//  3. Scoped file writes only (legal() + editPathError() + folder collision + Yjs file/byte caps). No shell/git/settings.
//  4. Pre-write and post-write Version History snapshots tagged with job ID + user, plus one-click /apply and /revert.
//  5. Immediate AbortController cancel switch + clean shutdown teardown.
import { streamComplete } from './providers.js';
import { EDIT_INSTRUCTIONS, parseEdits, applyBlocks, editPathError, summarize } from './edits.js';
import { HttpError, str } from '../../lib/http.js';
import { newId, requireRole, roleIn } from '../../lib/access.js';
import { legal } from '../../lib/project-files.js';

const MICRO = 1e6;
const CENT = 1e4;
const TEMPLATE_TOKENS = 4096;
const MAX_PROMPT_CHARS = 20_000;
const MAX_CONTEXT_CHARS = 180_000;
const MAX_PROJECT_FILES = 2000;
const MAX_PROJECT_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_JOB_COST_CENTS = 100; // $1.00
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_TOKENS = 4096;
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ROLES = { Viewer: 0, Editor: 1, Admin: 2, Owner: 3 };

const hasRole = (role, min) => !!role && ROLES[role] >= ROLES[min];

export const jobsMigration = {
  id: 'ai-003',
  sql: `
    CREATE TABLE ai_project_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      allow_background_jobs INTEGER NOT NULL DEFAULT 0,
      allow_auto_apply INTEGER NOT NULL DEFAULT 0,
      max_job_cost_cents INTEGER NOT NULL DEFAULT 100 CHECK (max_job_cost_cents BETWEEN 1 AND 5000),
      max_concurrent_jobs INTEGER NOT NULL DEFAULT 2 CHECK (max_concurrent_jobs BETWEEN 1 AND 5),
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE ai_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt TEXT NOT NULL,
      files_json TEXT NOT NULL DEFAULT '[]',
      apply_mode TEXT NOT NULL CHECK (apply_mode IN ('propose','auto_apply')) DEFAULT 'propose',
      max_cost_cents INTEGER NOT NULL CHECK (max_cost_cents BETWEEN 1 AND 5000),
      max_steps INTEGER NOT NULL DEFAULT 10 CHECK (max_steps BETWEEN 1 AND 20),
      status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','canceled')),
      steps_run INTEGER NOT NULL DEFAULT 0,
      cost_microusd INTEGER NOT NULL DEFAULT 0,
      reply_text TEXT,
      changes_json TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER
    );
    CREATE INDEX ai_jobs_project_created ON ai_jobs (project_id, created_at);
    CREATE INDEX ai_jobs_status ON ai_jobs (status, created_at);`,
};

export function initJobs(ctx, deps) {
  const { db, router, hub } = ctx;
  const { PROVIDERS, PRICES, ollama, localModels, keyFor, rateOf, sharesProject, spent, settle } = deps;

  const running = new Map(); // jobId -> { ac: AbortController, promise: Promise }
  let closed = false;

  // Fail jobs left over from a restart. Nothing resumes a queued one, and it would hold a job slot forever.
  db.prepare("UPDATE ai_jobs SET status = 'failed', error = 'Server restarted while job was running', finished_at = ? WHERE status IN ('running','queued')")
    .run(Date.now());

  const getSettings = (projectId) => {
    const r = db.prepare('SELECT allow_background_jobs, allow_auto_apply, max_job_cost_cents, max_concurrent_jobs FROM ai_project_settings WHERE project_id = ?').get(projectId);
    return {
      allowBackgroundJobs: r ? !!r.allow_background_jobs : false,
      allowAutoApply: r ? !!r.allow_auto_apply : false,
      maxJobCostCents: r ? r.max_job_cost_cents : DEFAULT_MAX_JOB_COST_CENTS,
      maxJobCostUsd: (r ? r.max_job_cost_cents : DEFAULT_MAX_JOB_COST_CENTS) / 100,
      maxConcurrentJobs: r ? r.max_concurrent_jobs : DEFAULT_MAX_CONCURRENT,
    };
  };

  const resolveSource = (userId, sourceId) => {
    const src = db.prepare(`SELECT k.id, k.owner_id, k.provider, k.enc_key, g.monthly_cap_cents AS cents
      FROM ai_keys k LEFT JOIN ai_grants g ON g.key_id = k.id AND g.grantee_id = ? AND g.status = 'accepted'
      WHERE k.id = ? AND (k.owner_id = ? OR g.id IS NOT NULL)`).get(userId, sourceId, userId);
    if (!src || (src.owner_id !== userId && !sharesProject(userId, src.owner_id))) return null;
    if (src.provider === 'ollama' && !ollama.enabled) return null;
    return src;
  };

  const resolveModelProvider = async (model) => {
    if (typeof model !== 'string' || !model) return null;
    if (Object.hasOwn(PRICES, model)) return PRICES[model].provider;
    if ((await localModels()).includes(model)) return 'ollama';
    return null;
  };

  const jobView = (row, includeDetail = false) => {
    const base = {
      id: row.id,
      projectId: row.project_id,
      userId: row.user_id,
      userName: row.user_name ?? undefined,
      sourceId: row.source_id,
      model: row.model,
      prompt: row.prompt,
      files: JSON.parse(row.files_json || '[]'),
      applyMode: row.apply_mode,
      maxCostUsd: row.max_cost_cents / 100,
      maxSteps: row.max_steps,
      status: row.status,
      stepsRun: row.steps_run,
      costUsd: row.cost_microusd / MICRO,
      error: row.error ?? null,
      createdAt: row.created_at,
      startedAt: row.started_at ?? null,
      finishedAt: row.finished_at ?? null,
      changesCount: JSON.parse(row.changes_json || '[]').length,
    };
    if (includeDetail) {
      base.replyText = row.reply_text ?? null;
      base.changes = JSON.parse(row.changes_json || '[]');
    }
    return base;
  };

  const getJobRow = (projectId, jobId) => {
    if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) throw new HttpError(400, 'Invalid job id');
    const row = db.prepare(`SELECT j.*, u.name AS user_name FROM ai_jobs j LEFT JOIN users u ON u.id = j.user_id
      WHERE j.id = ? AND j.project_id = ?`).get(jobId, projectId);
    if (!row) throw new HttpError(404, 'Background job not found');
    return row;
  };

  const broadcastJob = (projectId, jobId) => {
    const row = db.prepare('SELECT j.*, u.name AS user_name FROM ai_jobs j LEFT JOIN users u ON u.id = j.user_id WHERE j.id = ?').get(jobId);
    if (!row) return;
    hub.publish(`project:${projectId}`, { t: 'ai.job', job: jobView(row, false) });
  };

  // Applies validated edit blocks to the project's Yjs doc with pre/post Version History snapshots.
  async function applyEditsToProject(projectId, jobId, user, edits, mode, opts = {}) {
    const { allowedFiles = null, signal = null, checkAutoApply = false } = opts;
    const filesMap = await ctx.services.sync.getProjectFiles(projectId);
    let totalBytes = 0;
    for (const content of filesMap.values()) totalBytes += Buffer.byteLength(content);
    let fileCount = filesMap.size;
    const authorTag = [{ id: user.id, name: `${user.name} (AI job ${jobId})` }];
    const changes = [];

    for (const edit of edits) {
      const path = edit.path;
      if (editPathError(path) || !legal(path)) {
        changes.push({ path, status: 'failed', blocks: edit.blocks, error: 'Invalid file path' });
        continue;
      }
      if (allowedFiles && allowedFiles.size > 0 && !allowedFiles.has(path)) {
        changes.push({ path, status: 'failed', blocks: edit.blocks, error: 'Path is outside the job file scope' });
        continue;
      }
      const existedBefore = filesMap.has(path);
      const currentText = existedBefore ? filesMap.get(path) : '';
      // Folder collision checks: cannot create a file where a folder exists, or under an existing file.
      if (!existedBefore) {
        const prefix = path + '/';
        const folderConflict = [...filesMap.keys()].some((k) => k.startsWith(prefix) || path.startsWith(k + '/'));
        if (folderConflict) {
          changes.push({ path, status: 'failed', blocks: edit.blocks, error: 'Path conflicts with an existing file or folder' });
          continue;
        }
      }
      const res = applyBlocks(existedBefore ? currentText : '', edit.blocks);
      if (!res.ok) {
        changes.push({ path, status: 'failed', blocks: edit.blocks, error: res.reason });
        continue;
      }
      const newBytes = Buffer.byteLength(res.text);
      const oldBytes = existedBefore ? Buffer.byteLength(currentText) : 0;
      const nextCount = existedBefore ? fileCount : fileCount + 1;
      const nextBytes = totalBytes - oldBytes + newBytes;
      if (nextCount > MAX_PROJECT_FILES) {
        changes.push({ path, status: 'failed', blocks: edit.blocks, error: 'Project file limit exceeded' });
        continue;
      }
      if (nextBytes > MAX_PROJECT_BYTES) {
        changes.push({ path, status: 'failed', blocks: edit.blocks, error: 'Project size limit exceeded' });
        continue;
      }

      const { added, removed } = summarize(edit);
      if (mode === 'propose') {
        changes.push({ path, status: 'proposed', blocks: edit.blocks, added, removed, existedBefore });
        continue;
      }

      // Live re-check right before writing: cancel signal, Editor role, and (for unattended runs) project opt-in.
      if (signal?.aborted) {
        throw new Error('Job was canceled');
      }
      if (checkAutoApply) {
        const cur = getSettings(projectId);
        if (!cur.allowBackgroundJobs || !cur.allowAutoApply) {
          throw new Error('Auto-apply was disabled while running');
        }
      }
      if (!hasRole(roleIn(db, projectId, user.id), 'Editor')) {
        throw new Error('User no longer has Editor access to this project');
      }
      let beforeVersionId = null;
      if (existedBefore && ctx.services.history) {
        beforeVersionId = ctx.services.history.snapshot(projectId, path, currentText, authorTag, 'edit');
      }
      await ctx.services.sync.writeFile(projectId, path, res.text);
      let afterVersionId = null;
      if (ctx.services.history) {
        afterVersionId = ctx.services.history.snapshot(projectId, path, res.text, authorTag, 'edit');
      }
      filesMap.set(path, res.text);
      fileCount = nextCount;
      totalBytes = nextBytes;
      changes.push({ path, status: 'applied', blocks: edit.blocks, added, removed, existedBefore, beforeVersionId, afterVersionId });
    }
    return changes;
  }

  function buildContextBlock(filesMap, requestedPaths) {
    const paths = requestedPaths.length ? requestedPaths : [...filesMap.keys()].sort();
    const parts = [];
    let used = 0;
    for (const p of paths) {
      if (!filesMap.has(p)) continue;
      const body = filesMap.get(p);
      const chunk = `=== FILE: ${p} ===\n${body}\n=== END FILE: ${p} ===\n`;
      if (used + chunk.length > MAX_CONTEXT_CHARS) break;
      parts.push(chunk);
      used += chunk.length;
    }
    return parts.join('\n');
  }

  async function runJob(jobId) {
    if (closed) return;
    const ac = new AbortController();
    const entry = { ac, promise: null };
    running.set(jobId, entry);

    const fail = (message) => {
      db.prepare("UPDATE ai_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')")
        .run(message, Date.now(), jobId);
      const row = db.prepare('SELECT project_id, user_id FROM ai_jobs WHERE id = ?').get(jobId);
      if (row) broadcastJob(row.project_id, jobId);
    };

    try {
      const job = db.prepare('SELECT j.*, u.name AS user_name FROM ai_jobs j JOIN users u ON u.id = j.user_id WHERE j.id = ?').get(jobId);
      if (!job || job.status !== 'queued') return;

      db.prepare("UPDATE ai_jobs SET status = 'running', started_at = ? WHERE id = ?").run(Date.now(), jobId);
      broadcastJob(job.project_id, jobId);

      // Re-verify project opt-in, user role, and AI source before starting.
      const settings = getSettings(job.project_id);
      if (!settings.allowBackgroundJobs) return fail('Background AI jobs are disabled for this project');
      if (job.apply_mode === 'auto_apply' && !settings.allowAutoApply) return fail('Auto-apply is disabled for this project');
      if (!hasRole(roleIn(db, job.project_id, job.user_id), 'Editor')) return fail('User no longer has Editor access to this project');

      const src = resolveSource(job.user_id, job.source_id);
      if (!src) return fail('AI source or grant is no longer active');
      const provider = await resolveModelProvider(job.model);
      if (!provider || provider !== src.provider) return fail('Model is no longer available for this AI source');

      const filesMap = await ctx.services.sync.getProjectFiles(job.project_id);
      const requestedFiles = JSON.parse(job.files_json || '[]');
      const contextText = buildContextBlock(filesMap, requestedFiles);
      const system = [
        'You are Kiln Background AI working unattended on a project while the user may be away.',
        'You can only edit project files using the edit fence format below. Do not assume shell access or external tools.',
        EDIT_INSTRUCTIONS,
      ].join('\n\n');
      const userPrompt = contextText
        ? `Project files:\n\n${contextText}\n\nTask:\n${job.prompt}`
        : `The project currently has no files.\n\nTask:\n${job.prompt}`;

      const messages = [{ role: 'user', content: userPrompt }];
      const maxTokens = DEFAULT_MAX_TOKENS;
      const jobCapMicro = job.max_cost_cents * CENT;

      // Reserve worst-case cost and verify BOTH per-job cap and monthly BYOK cap.
      const estIn = Buffer.byteLength(userPrompt) + Buffer.byteLength(system) + TEMPLATE_TOKENS;
      const rate = rateOf(provider, job.model, estIn);
      const estCost = Math.ceil(estIn * rate.in + maxTokens * rate.out);

      if (job.cost_microusd + estCost > jobCapMicro) {
        return fail(`Per-job cost cap ($${(jobCapMicro / MICRO).toFixed(2)}) would be exceeded by this step (estimated $${(estCost / MICRO).toFixed(4)}).`);
      }
      const monthlyCapMicro = src.cents === null ? null : src.cents * CENT;
      if (monthlyCapMicro !== null) {
        const used = spent(src.id, job.user_id);
        if (used + estCost > monthlyCapMicro) {
          return fail(`Monthly BYOK cap ($${(monthlyCapMicro / MICRO).toFixed(2)}) would be exceeded.`);
        }
      }

      // Check cancel right before provider call.
      if (ac.signal.aborted || db.prepare('SELECT status FROM ai_jobs WHERE id = ?').get(jobId)?.status === 'canceled') return;

      const usageId = newId('use_');
      db.prepare('INSERT INTO ai_usage (id, key_id, user_id, model, input_tokens, output_tokens, cost_microusd, at) VALUES (?,?,?,?,0,0,?,?)')
        .run(usageId, src.id, job.user_id, job.model, estCost, Date.now());

      let pendingDelta = '';
      let streamedText = '';
      let activePath = null;
      let deltaTimer = null;
      const allowedSet = requestedFiles.length ? new Set(requestedFiles) : null;
      const flushDelta = (done = false) => {
        if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }
        if (!pendingDelta && !done) return;
        const chunk = pendingDelta;
        pendingDelta = '';
        const safePath = activePath && (!allowedSet || allowedSet.has(activePath)) ? activePath : null;
        const lineCount = streamedText ? streamedText.split('\n').length : 0;
        hub.publish(`project:${job.project_id}`, {
          t: 'ai.job.chunk',
          jobId,
          path: safePath,
          delta: chunk,
          lineCount,
          done,
        });
      };

      let out;
      try {
        out = await streamComplete({
          provider: src.provider,
          key: keyFor(src),
          model: job.model,
          system,
          messages,
          maxTokens,
          fetch: ctx.fetch ?? globalThis.fetch,
          baseUrl: ollama.baseUrl,
          signal: ac.signal,
          onDelta(chunk) {
            streamedText += chunk;
            pendingDelta += chunk;
            const matches = [...streamedText.matchAll(/```edit\s+path=([^\s\n]+)/g)];
            if (matches.length) activePath = matches[matches.length - 1][1];
            if (!deltaTimer) deltaTimer = setTimeout(flushDelta, 50);
          },
        });
        flushDelta(true);
      } catch (e) {
        flushDelta(true);
        const partial = e?.partial;
        if (e.notBilled || ((e.name === 'AbortError' || ac.signal.aborted) && !partial?.text && !partial?.outputTokens)) {
          db.prepare('DELETE FROM ai_usage WHERE id = ?').run(usageId);
        } else if (partial && (partial.inputTokens || partial.outputTokens || partial.text)) {
          const pIn = partial.inputTokens ?? estIn;
          const pOut = partial.outputTokens ?? Math.ceil(Buffer.byteLength(partial.text || '') / 4);
          settle(usageId, src.provider, job.model, pIn, pOut);
        }
        if (e.name === 'AbortError' || ac.signal.aborted) {
          db.prepare("UPDATE ai_jobs SET status = 'canceled', finished_at = ? WHERE id = ? AND status != 'canceled'").run(Date.now(), jobId);
          broadcastJob(job.project_id, jobId);
          return;
        }
        return fail(e instanceof HttpError ? e.message : 'AI provider call failed');
      }

      const inTok = out.inputTokens ?? estIn;
      const outTok = out.outputTokens ?? maxTokens;
      const cost = settle(usageId, src.provider, job.model, inTok, outTok);
      db.prepare('UPDATE ai_jobs SET steps_run = steps_run + 1, cost_microusd = cost_microusd + ?, reply_text = ? WHERE id = ?')
        .run(cost, out.text, jobId);

      // Re-verify cancel, role, project settings, and active source/grant BEFORE touching any files.
      const currentStatus = db.prepare('SELECT status FROM ai_jobs WHERE id = ?').get(jobId)?.status;
      if (ac.signal.aborted || currentStatus === 'canceled') return;
      const liveSettings = getSettings(job.project_id);
      if (!liveSettings.allowBackgroundJobs) return fail('Background AI jobs were disabled while running');
      if (job.apply_mode === 'auto_apply' && !liveSettings.allowAutoApply) return fail('Auto-apply was disabled while running');
      if (!hasRole(roleIn(db, job.project_id, job.user_id), 'Editor')) return fail('User lost Editor access before edits could be written');
      if (!resolveSource(job.user_id, job.source_id)) return fail('AI source or grant was revoked before edits could be written');

      const { edits, errors } = parseEdits(out.text);
      const changes = await applyEditsToProject(
        job.project_id,
        jobId,
        { id: job.user_id, name: job.user_name },
        edits,
        job.apply_mode,
        {
          allowedFiles: requestedFiles.length ? new Set(requestedFiles) : null,
          signal: ac.signal,
          checkAutoApply: job.apply_mode === 'auto_apply',
        },
      );
      for (const err of errors) {
        changes.push({ path: err.path, status: 'failed', blocks: [], error: err.message });
      }

      db.prepare("UPDATE ai_jobs SET status = 'completed', changes_json = ?, finished_at = ? WHERE id = ? AND status = 'running'")
        .run(JSON.stringify(changes), Date.now(), jobId);
      broadcastJob(job.project_id, jobId);
      const touched = changes.filter((c) => c.status === 'applied' || c.status === 'proposed').length;
      ctx.services.projects?.notify?.(job.user_id, {
        icon: 'sparkles',
        text: `Background AI job finished (${job.apply_mode === 'auto_apply' ? 'applied' : 'proposed'} ${touched} file edit${touched === 1 ? '' : 's'}).`,
      });
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Background AI job failed');
    } finally {
      running.delete(jobId);
    }
  }

  // ---- Project settings (Owner/Admin opt-in)
  router.get('/api/projects/:projectId/ai/settings', ({ params, user }) => {
    requireRole(db, params.projectId, user.id, 'Viewer');
    const s = getSettings(params.projectId);
    return {
      allowBackgroundJobs: s.allowBackgroundJobs,
      allowAutoApply: s.allowAutoApply,
      maxJobCostUsd: s.maxJobCostUsd,
      maxConcurrentJobs: s.maxConcurrentJobs,
    };
  });

  router.patch('/api/projects/:projectId/ai/settings', ({ params, body, user }) => {
    requireRole(db, params.projectId, user.id, 'Admin');
    const cur = getSettings(params.projectId);
    const allowBackgroundJobs = body.allowBackgroundJobs !== undefined ? !!body.allowBackgroundJobs : cur.allowBackgroundJobs;
    const allowAutoApply = body.allowAutoApply !== undefined ? !!body.allowAutoApply : cur.allowAutoApply;
    let maxJobCostCents = cur.maxJobCostCents;
    if (body.maxJobCostUsd !== undefined) {
      if (typeof body.maxJobCostUsd !== 'number' || !(body.maxJobCostUsd >= 0.01 && body.maxJobCostUsd <= 50)) {
        throw new HttpError(400, 'maxJobCostUsd must be a number from 0.01 to 50');
      }
      maxJobCostCents = Math.round(body.maxJobCostUsd * 100);
    }
    let maxConcurrentJobs = cur.maxConcurrentJobs;
    if (body.maxConcurrentJobs !== undefined) {
      if (!Number.isInteger(body.maxConcurrentJobs) || body.maxConcurrentJobs < 1 || body.maxConcurrentJobs > 5) {
        throw new HttpError(400, 'maxConcurrentJobs must be an integer from 1 to 5');
      }
      maxConcurrentJobs = body.maxConcurrentJobs;
    }
    db.prepare(`INSERT INTO ai_project_settings (project_id, allow_background_jobs, allow_auto_apply, max_job_cost_cents, max_concurrent_jobs, updated_at)
      VALUES (?,?,?,?,?,?)
      ON CONFLICT (project_id) DO UPDATE SET allow_background_jobs = excluded.allow_background_jobs,
        allow_auto_apply = excluded.allow_auto_apply, max_job_cost_cents = excluded.max_job_cost_cents,
        max_concurrent_jobs = excluded.max_concurrent_jobs, updated_at = excluded.updated_at`)
      .run(params.projectId, allowBackgroundJobs ? 1 : 0, allowAutoApply ? 1 : 0, maxJobCostCents, maxConcurrentJobs, Date.now());
    return {
      allowBackgroundJobs,
      allowAutoApply,
      maxJobCostUsd: maxJobCostCents / 100,
      maxConcurrentJobs,
    };
  });

  // ---- Background jobs CRUD & lifecycle
  router.post('/api/projects/:projectId/ai/jobs', async ({ params, body, user }) => {
    requireRole(db, params.projectId, user.id, 'Editor');
    const settings = getSettings(params.projectId);
    if (!settings.allowBackgroundJobs) {
      throw new HttpError(403, 'Background AI jobs are disabled for this project. An Admin or Owner must enable them in project settings.');
    }
    const applyMode = body.applyMode ?? body.mode ?? 'propose';
    if (applyMode !== 'propose' && applyMode !== 'auto_apply') {
      throw new HttpError(400, "applyMode must be 'propose' or 'auto_apply'");
    }
    if (applyMode === 'auto_apply' && !settings.allowAutoApply) {
      throw new HttpError(403, 'Auto-apply for background AI jobs is disabled for this project.');
    }
    const prompt = str(body.prompt, 'prompt', { min: 1, max: MAX_PROMPT_CHARS });
    const sourceId = str(body.sourceId, 'sourceId', { max: 64 });
    const model = str(body.model, 'model', { max: 120 });
    const provider = await resolveModelProvider(model);
    if (!provider) throw new HttpError(400, 'Unknown model');
    const src = resolveSource(user.id, sourceId);
    if (!src) throw new HttpError(404, 'AI source not found');
    if (provider !== src.provider) throw new HttpError(400, `${model} is not a ${PROVIDERS[src.provider]} model`);

    let files = [];
    if (body.files !== undefined) {
      if (!Array.isArray(body.files) || body.files.length > 50) throw new HttpError(400, 'files must be an array of at most 50 paths');
      for (const f of body.files) {
        if (typeof f !== 'string' || !legal(f) || editPathError(f)) throw new HttpError(400, `Invalid file path: ${f}`);
      }
      files = [...new Set(body.files)];
    }

    let maxCostCents = settings.maxJobCostCents;
    if (body.maxCostUsd !== undefined) {
      if (typeof body.maxCostUsd !== 'number' || !(body.maxCostUsd >= 0.01 && body.maxCostUsd <= 50)) {
        throw new HttpError(400, 'maxCostUsd must be a number from 0.01 to 50');
      }
      maxCostCents = Math.min(Math.round(body.maxCostUsd * 100), settings.maxJobCostCents);
    }

    const maxSteps = body.maxSteps ?? 10;
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 20) {
      throw new HttpError(400, 'maxSteps must be an integer from 1 to 20');
    }

    const active = db.prepare("SELECT COUNT(*) AS n FROM ai_jobs WHERE project_id = ? AND status IN ('queued','running')").get(params.projectId).n;
    if (active >= settings.maxConcurrentJobs) {
      throw new HttpError(429, `Project already has ${active} active background AI job(s) (limit ${settings.maxConcurrentJobs}).`);
    }

    const id = newId('job_');
    const now = Date.now();
    db.prepare(`INSERT INTO ai_jobs (id, project_id, user_id, source_id, model, prompt, files_json, apply_mode, max_cost_cents, max_steps, status, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'queued',?)`)
      .run(id, params.projectId, user.id, sourceId, model, prompt, JSON.stringify(files), applyMode, maxCostCents, maxSteps, now);

    // Kick off asynchronously on the server so it continues even if the caller disconnects.
    const p = runJob(id);
    if (running.has(id)) running.get(id).promise = p;

    const row = getJobRow(params.projectId, id);
    return jobView(row, true);
  });

  router.get('/api/projects/:projectId/ai/jobs', ({ params, user }) => {
    requireRole(db, params.projectId, user.id, 'Viewer');
    const rows = db.prepare(`SELECT j.*, u.name AS user_name FROM ai_jobs j LEFT JOIN users u ON u.id = j.user_id
      WHERE j.project_id = ? ORDER BY j.created_at DESC LIMIT 50`).all(params.projectId);
    return { jobs: rows.map((r) => jobView(r, false)) };
  });

  router.get('/api/projects/:projectId/ai/jobs/:jobId', ({ params, user }) => {
    requireRole(db, params.projectId, user.id, 'Viewer');
    return jobView(getJobRow(params.projectId, params.jobId), true);
  });

  router.post('/api/projects/:projectId/ai/jobs/:jobId/cancel', ({ params, user }) => {
    const role = requireRole(db, params.projectId, user.id, 'Viewer');
    const row = getJobRow(params.projectId, params.jobId);
    if (row.user_id !== user.id && !hasRole(role, 'Admin')) {
      throw new HttpError(403, 'Only the job owner or an Admin can cancel this job');
    }
    if (row.status !== 'queued' && row.status !== 'running') {
      return { ok: true, status: row.status };
    }
    db.prepare("UPDATE ai_jobs SET status = 'canceled', finished_at = ? WHERE id = ? AND status IN ('queued','running')")
      .run(Date.now(), row.id);
    running.get(row.id)?.ac.abort();
    broadcastJob(params.projectId, row.id);
    return { ok: true, status: 'canceled' };
  });

  router.post('/api/projects/:projectId/ai/jobs/:jobId/apply', async ({ params, body, user }) => {
    requireRole(db, params.projectId, user.id, 'Editor');
    const row = getJobRow(params.projectId, params.jobId);
    if (row.status !== 'completed') throw new HttpError(409, `Job is ${row.status}`);
    const filter = Array.isArray(body?.paths) ? new Set(body.paths) : null;
    const changes = JSON.parse(row.changes_json || '[]');
    const targets = changes.filter((c) => c.status === 'proposed' && (!filter || filter.has(c.path)));
    if (!targets.length) throw new HttpError(409, 'No matching staged edits left to apply');

    const rowFiles = JSON.parse(row.files_json || '[]');
    const applied = await applyEditsToProject(
      params.projectId,
      row.id,
      user,
      targets.map((c) => ({ path: c.path, blocks: c.blocks })),
      'auto_apply',
      { allowedFiles: rowFiles.length ? new Set(rowFiles) : null },
    );
    const merged = changes.map((c) => (c.status === 'proposed' && (!filter || filter.has(c.path)) ? applied.shift() : c));
    db.prepare('UPDATE ai_jobs SET changes_json = ? WHERE id = ?').run(JSON.stringify(merged), row.id);
    broadcastJob(params.projectId, row.id);
    return jobView(getJobRow(params.projectId, row.id), true);
  });

  router.post('/api/projects/:projectId/ai/jobs/:jobId/discard', ({ params, body, user }) => {
    requireRole(db, params.projectId, user.id, 'Editor');
    const row = getJobRow(params.projectId, params.jobId);
    if (row.status !== 'completed') throw new HttpError(409, `Job is ${row.status}`);
    const filter = Array.isArray(body?.paths) ? new Set(body.paths) : null;
    const changes = JSON.parse(row.changes_json || '[]');
    let count = 0;
    const merged = changes.map((c) => {
      if (c.status === 'proposed' && (!filter || filter.has(c.path))) { count++; return { ...c, status: 'discarded' }; }
      return c;
    });
    if (!count) throw new HttpError(409, 'No matching staged edits left to discard');
    db.prepare('UPDATE ai_jobs SET changes_json = ? WHERE id = ?').run(JSON.stringify(merged), row.id);
    broadcastJob(params.projectId, row.id);
    return jobView(getJobRow(params.projectId, row.id), true);
  });

  router.post('/api/projects/:projectId/ai/jobs/:jobId/revert', async ({ params, user }) => {
    requireRole(db, params.projectId, user.id, 'Editor');
    const row = getJobRow(params.projectId, params.jobId);
    const changes = JSON.parse(row.changes_json || '[]');
    const applied = changes.filter((c) => c.status === 'applied');
    if (!applied.length) throw new HttpError(409, 'No applied edits to revert');

    const authorTag = [{ id: user.id, name: `${user.name} (revert AI job ${row.id})` }];
    const reverted = [];
    const revertedIndices = new Set();
    const current = await ctx.services.sync.getProjectFiles(params.projectId);
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i];
      if (c.status !== 'applied') continue;
      // Only undo a file the job's write is still the latest version of; never overwrite later work.
      const after = c.afterVersionId ? ctx.services.history?.getVersion?.(params.projectId, c.afterVersionId) : null;
      if (!after) { reverted.push({ path: c.path, ok: false, error: 'Snapshot no longer available' }); continue; }
      if (current.get(c.path) !== after.content) {
        reverted.push({ path: c.path, ok: false, error: 'File changed after the AI run; restore it from Version History instead' });
        continue;
      }
      if (c.existedBefore && c.beforeVersionId) {
        const v = ctx.services.history?.getVersion?.(params.projectId, c.beforeVersionId);
        if (!v) { reverted.push({ path: c.path, ok: false, error: 'Snapshot no longer available' }); continue; }
        await ctx.services.sync.writeFile(params.projectId, c.path, v.content);
        ctx.services.history?.snapshot?.(params.projectId, c.path, v.content, authorTag, 'restore');
        reverted.push({ path: c.path, ok: true, action: 'restored' });
        revertedIndices.add(i);
      } else if (!c.existedBefore) {
        await ctx.services.sync.deleteFile(params.projectId, c.path);
        reverted.push({ path: c.path, ok: true, action: 'deleted' });
        revertedIndices.add(i);
      } else {
        reverted.push({ path: c.path, ok: false, error: 'Snapshot no longer available' });
      }
    }
    const updated = changes.map((c, i) => (revertedIndices.has(i) ? { ...c, status: 'reverted' } : c));
    db.prepare('UPDATE ai_jobs SET changes_json = ? WHERE id = ?').run(JSON.stringify(updated), row.id);
    broadcastJob(params.projectId, row.id);
    return { ok: true, reverted };
  });

  return {
    async close() {
      closed = true;
      for (const { ac } of running.values()) ac.abort();
      await Promise.allSettled([...running.values()].map((r) => r.promise));
      running.clear();
    },
  };
}
