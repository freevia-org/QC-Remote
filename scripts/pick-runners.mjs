// Chooses, per job, between a local self-hosted runner and a GitHub-hosted one,
// so a dispatched workflow uses a local runner only when one is free and never
// waits for a paused, offline or busy machine.
//
// Input (environment):
//   QC_RUNNER_MODE     auto (default) | local | hosted
//   QC_RUNNER_POOLS    one job per line: "<job> <local-label> <hosted-label>",
//                      in priority order (the first lines get the free runners)
//   QC_RUNNER_STATUS_TOKEN  optional token that may read this repository's
//                      self-hosted runners (fine-grained PAT, Administration:
//                      read). Without it, or if any lookup fails, auto mode
//                      cannot see a local runner and every job goes hosted.
//   GITHUB_TOKEN       the job token (actions: read): this repository's queued
//                      jobs that already wait for a local label
//   GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT
// Output: runners=<JSON object job -> runs-on label>
//
// A local label is free when it has an online runner that is not busy, minus the
// jobs of other runs already queued for it. Each free runner takes one job, in
// the listed order; a second job on the same runner would only queue behind
// the first, which is slower than a hosted runner that starts at once.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function parsePools(text) {
  const pools = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part))) {
      throw new Error(`Invalid runner pool line: ${line}`);
    }
    const [job, local, hosted] = parts;
    if (pools.some((pool) => pool.job === job)) throw new Error(`Duplicate runner pool job: ${job}`);
    pools.push({ job, local, hosted });
  }
  if (pools.length === 0) throw new Error('No runner pools were given.');
  return pools;
}

/** free: Map(local label -> number of runners that can start a job now). */
export function assign(pools, mode, free) {
  const remaining = new Map(free);
  const runners = {};
  for (const { job, local, hosted } of pools) {
    if (mode === 'local') runners[job] = local;
    else if (mode === 'hosted') runners[job] = hosted;
    else if ((remaining.get(local) ?? 0) > 0) {
      runners[job] = local;
      remaining.set(local, remaining.get(local) - 1);
    } else runners[job] = hosted;
  }
  return runners;
}

/** runners: GitHub runner objects; queued: label arrays of other runs' queued jobs. */
export function freeRunners(labels, runners, queued) {
  const free = new Map();
  for (const label of labels) {
    const idle = runners.filter((runner) => runner.status === 'online' && runner.busy === false
      && (runner.labels ?? []).some((entry) => entry?.name === label)).length;
    const waiting = queued.filter((jobLabels) => jobLabels.includes(label)).length;
    free.set(label, Math.max(0, idle - waiting));
  }
  return free;
}

async function github(path, token) {
  const response = await fetch(`https://api.github.com/${path}`, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GET ${path}: HTTP ${response.status}`);
  return response.json();
}

export async function lookUpFree(labels, { repository, runId, statusToken, jobToken, request = github }) {
  if (!statusToken) throw new Error('QC_RUNNER_STATUS_TOKEN is not set, so local runner status is unknown.');
  const { runners = [] } = await request(`repos/${repository}/actions/runners?per_page=100`, statusToken);
  const queued = [];
  if (jobToken) {
    for (const status of ['queued', 'in_progress']) {
      const { workflow_runs: runs = [] } = await request(`repos/${repository}/actions/runs?status=${status}&per_page=50`, jobToken);
      for (const run of runs) {
        if (String(run.id) === String(runId)) continue;
        const { jobs = [] } = await request(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`, jobToken);
        for (const job of jobs) if (job.status === 'queued') queued.push(job.labels ?? []);
      }
    }
  }
  return freeRunners(labels, runners, queued);
}

export async function pickRunners(env, { request } = {}) {
  const mode = (env.QC_RUNNER_MODE || 'auto').trim();
  if (!['auto', 'local', 'hosted'].includes(mode)) throw new Error(`Unknown runner mode: ${mode}`);
  const pools = parsePools(env.QC_RUNNER_POOLS);
  let free = new Map();
  let note = `mode ${mode}`;
  if (mode === 'auto') {
    try {
      free = await lookUpFree([...new Set(pools.map((pool) => pool.local))], {
        repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID,
        statusToken: env.QC_RUNNER_STATUS_TOKEN, jobToken: env.GITHUB_TOKEN, request,
      });
      note = `free local runners: ${[...free].map(([label, count]) => `${label}=${count}`).join(', ')}`;
    } catch (error) {
      note = `local runners unavailable (${error.message}); every job goes hosted`;
    }
  }
  return { runners: assign(pools, mode, free), note };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { runners, note } = await pickRunners(process.env);
  console.log(note);
  for (const [job, label] of Object.entries(runners)) console.log(`${job}: ${label}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `runners=${JSON.stringify(runners)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Runner selection\n\n${note}\n\n| Job | Runner |\n|---|---|\n${
      Object.entries(runners).map(([job, label]) => `| ${job} | ${label} |`).join('\n')}\n`);
  }
}
