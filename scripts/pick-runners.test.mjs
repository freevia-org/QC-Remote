import assert from 'node:assert/strict';
import test from 'node:test';
import { assign, freeRunners, parsePools, pickRunners } from './pick-runners.mjs';

const POOLS = 'tests qc-remote-i5-windows windows-latest\nrust qc-remote-i5-windows windows-latest\nts qc-remote-i5-linux ubuntu-latest\n';
const runner = (label, status, busy) => ({ status, busy, labels: [{ name: 'self-hosted' }, { name: label }] });

test('pool lines are validated', () => {
  assert.deepEqual(parsePools(POOLS)[0], { job: 'tests', local: 'qc-remote-i5-windows', hosted: 'windows-latest' });
  assert.throws(() => parsePools('tests only-two'));
  assert.throws(() => parsePools('a b c\na d e'), /Duplicate/);
  assert.throws(() => parsePools('a $(x) c'));
  assert.throws(() => parsePools(''), /No runner pools/);
});

test('each free local runner takes one job, in priority order; the rest go hosted', () => {
  const pools = parsePools(POOLS);
  assert.deepEqual(assign(pools, 'auto', new Map([['qc-remote-i5-windows', 1], ['qc-remote-i5-linux', 0]])),
    { tests: 'qc-remote-i5-windows', rust: 'windows-latest', ts: 'ubuntu-latest' });
  assert.deepEqual(assign(pools, 'local', new Map()), { tests: 'qc-remote-i5-windows', rust: 'qc-remote-i5-windows', ts: 'qc-remote-i5-linux' });
  assert.deepEqual(assign(pools, 'hosted', new Map([['qc-remote-i5-windows', 9]])), { tests: 'windows-latest', rust: 'windows-latest', ts: 'ubuntu-latest' });
});

test('offline, busy and already-claimed runners are not free', () => {
  const free = freeRunners(['qc-remote-i5-linux', 'qc-remote-macmini'], [
    runner('qc-remote-i5-linux', 'online', false),
    runner('qc-remote-i5-linux', 'online', true),
    runner('qc-remote-macmini', 'offline', false),
  ], [['qc-remote-i5-linux']]);
  assert.equal(free.get('qc-remote-i5-linux'), 0);
  assert.equal(free.get('qc-remote-macmini'), 0);
  assert.equal(freeRunners(['qc-remote-i5-linux'], [runner('qc-remote-i5-linux', 'online', false)], []).get('qc-remote-i5-linux'), 1);
});

test('auto mode without a status token, or with a failing lookup, never waits for a local runner', async () => {
  const base = { QC_RUNNER_POOLS: POOLS, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1' };
  const none = await pickRunners(base);
  assert.deepEqual(Object.values(none.runners), ['windows-latest', 'windows-latest', 'ubuntu-latest']);
  const failing = await pickRunners({ ...base, QC_RUNNER_STATUS_TOKEN: 't' }, { request: async () => { throw new Error('HTTP 403'); } });
  assert.match(failing.note, /HTTP 403/);
  assert.deepEqual(Object.values(failing.runners), ['windows-latest', 'windows-latest', 'ubuntu-latest']);
});

test('auto mode uses an idle local runner and skips this run and running jobs when counting the queue', async () => {
  const request = async (path) => {
    if (path.endsWith('/actions/runners?per_page=100')) return { runners: [runner('qc-remote-i5-windows', 'online', false), runner('qc-remote-i5-linux', 'online', false)] };
    if (path.includes('status=queued')) return { workflow_runs: [{ id: 1 }, { id: 2 }] };
    if (path.includes('status=in_progress')) return { workflow_runs: [] };
    if (path.includes('/runs/1/')) throw new Error('this run must be skipped');
    return { jobs: [{ status: 'queued', labels: ['qc-remote-i5-linux'] }, { status: 'in_progress', labels: ['qc-remote-i5-windows'] }] };
  };
  const result = await pickRunners({ QC_RUNNER_POOLS: POOLS, QC_RUNNER_STATUS_TOKEN: 't', GITHUB_TOKEN: 'g', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1' }, { request });
  assert.deepEqual(result.runners, { tests: 'qc-remote-i5-windows', rust: 'windows-latest', ts: 'ubuntu-latest' });
});

test('an unknown mode is an error rather than a silent default', async () => {
  await assert.rejects(pickRunners({ QC_RUNNER_MODE: 'cloud', QC_RUNNER_POOLS: POOLS }), /Unknown runner mode/);
});
