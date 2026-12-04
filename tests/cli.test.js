import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCli, parseArgs } from '../src/cli.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketdesk-cli-'));
  return path.join(dir, 'db.json');
}

/** Capture stdout/stderr of an in-process runCli call. */
async function run(argv, dataFile) {
  let stdout = '';
  let stderr = '';
  const out = { write: (s) => { stdout += s; } };
  const err = { write: (s) => { stderr += s; } };
  const code = await runCli(['--data', dataFile, ...argv], { out, err });
  return { code, stdout, stderr };
}

const CREATE = [
  'create',
  '--title', 'Login page returns 500',
  '--description', 'Submitting the form returns a 500.',
  '--requester', 'ana@example.com',
  '--priority', 'high',
  '--tags', 'login,sso',
];

test('parseArgs splits flags, --key=value and positionals', () => {
  const { flags, positionals } = parseArgs([
    '--data', '/tmp/x.json', 'show', 'TD-1001', '--json', '--port=4000',
  ]);
  assert.deepEqual(positionals, ['show', 'TD-1001']);
  assert.equal(flags.data, '/tmp/x.json');
  assert.equal(flags.json, true);
  assert.equal(flags.port, '4000');
});

test('help and version exit 0', async () => {
  const file = tmpFile();
  assert.equal((await run(['help'], file)).code, 0);
  assert.match((await run(['help'], file)).stdout, /ticketdesk/);
  assert.match((await run(['version'], file)).stdout, /ticketdesk 1\.0\.0/);
  assert.equal((await run([], file)).code, 0);
});

test('unknown command exits 1 and prints help', async () => {
  const file = tmpFile();
  const { code, stdout, stderr } = await run(['explode'], file);
  assert.equal(code, 1);
  assert.match(stderr, /unknown command: explode/);
  assert.match(stdout, /Usage/);
});

test('create + show + list round-trip through the CLI', async () => {
  const file = tmpFile();
  const created = await run(CREATE, file);
  assert.equal(created.code, 0);
  assert.match(created.stdout, /Created TD-1001 — Login page returns 500 \(high/);

  const shown = await run(['show', 'TD-1001'], file);
  assert.equal(shown.code, 0);
  assert.match(shown.stdout, /Requester:\s+ana@example\.com/);
  assert.match(shown.stdout, /Tags:\s+login, sso/);
  assert.match(shown.stdout, /First resp:.*due.*on_track/);

  const listed = await run(['list'], file);
  assert.match(listed.stdout, /TD-1001 \[open\] \(high\) Login page returns 500/);
  const empty = await run(['list', '--status', 'closed'], file);
  assert.match(empty.stdout, /No tickets\./);
});

test('create --json emits machine-readable output', async () => {
  const file = tmpFile();
  const { code, stdout } = await run([...CREATE, '--json'], file);
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.ticket.id, 'TD-1001');
  assert.equal(parsed.ticket.priority, 'high');
});

test('assign, status and comment drive the ticket forward', async () => {
  const file = tmpFile();
  await run(CREATE, file);
  assert.match((await run(['assign', 'TD-1001', '--to', 'omar'], file)).stdout, /Assigned TD-1001 to omar/);
  assert.match((await run(['status', 'TD-1001', '--to', 'in_progress'], file)).stdout, /now in_progress/);
  const commented = await run(
    ['comment', 'TD-1001', '--author', 'omar', '--body', 'Reproduced.', '--internal'],
    file,
  );
  assert.match(commented.stdout, /Comment #1 added/);
  const shown = await run(['show', 'TD-1001'], file);
  assert.match(shown.stdout, /omar \(internal\)/);
  assert.match(shown.stdout, /Reproduced\./);
});

test('assign --to none unassigns', async () => {
  const file = tmpFile();
  await run(CREATE, file);
  await run(['assign', 'TD-1001', '--to', 'omar'], file);
  const { stdout } = await run(['assign', 'TD-1001', '--to', 'none'], file);
  assert.match(stdout, /Assigned TD-1001 to nobody/);
});

test('illegal status move exits 1 with a coded error', async () => {
  const file = tmpFile();
  await run(CREATE, file);
  await run(['status', 'TD-1001', '--to', 'resolved'], file);
  const { code, stderr } = await run(['status', 'TD-1001', '--to', 'in_progress'], file);
  assert.equal(code, 1);
  assert.match(stderr, /INVALID_TRANSITION/);
});

test('missing required options and unknown tickets exit 1', async () => {
  const file = tmpFile();
  const missing = await run(['create', '--title', 'x'], file);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /missing required option --description/);
  const unknown = await run(['show', 'TD-9999'], file);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /NOT_FOUND/);
});

test('search, stats and overdue work end to end', async () => {
  const file = tmpFile();
  await run(CREATE, file);
  await run(
    ['create', '--title', 'Export is slow', '--description', 'CSV export is slow.',
     '--requester', 'bob@example.com'],
    file,
  );
  const found = await run(['search', 'export'], file);
  assert.match(found.stdout, /TD-1002/);
  assert.doesNotMatch(found.stdout, /TD-1001/);
  const none = await run(['search', 'zzz-no-match'], file);
  assert.match(none.stdout, /No tickets match\./);
  const stats = await run(['stats'], file);
  assert.match(stats.stdout, /Tickets: 2/);
  assert.match(stats.stdout, /high=1/);
  const overdue = await run(['overdue'], file);
  assert.match(overdue.stdout, /Nothing overdue\./);
  const statsJson = await run(['stats', '--json'], file);
  assert.equal(JSON.parse(statsJson.stdout).stats.total, 2);
});

test('the real entry point works as a spawned process', () => {
  const file = tmpFile();
  const cli = path.resolve(import.meta.dirname, '../src/cli.js');
  const res = spawnSync(
    process.execPath,
    [cli, '--data', file, 'create', '--title', 'Spawned', '--description', 'd', '--requester', 'a@b.c'],
    { encoding: 'utf8' },
  );
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Created TD-1001/);
  const list = spawnSync(process.execPath, [cli, '--data', file, 'list'], { encoding: 'utf8' });
  assert.equal(list.status, 0);
  assert.match(list.stdout, /Spawned/);
});
