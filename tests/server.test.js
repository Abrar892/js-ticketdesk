import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TicketDesk } from '../src/tickets.js';
import { createServer } from '../src/server.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketdesk-api-'));
  return path.join(dir, 'db.json');
}

/** Start a server on a random port; returns a client + close. */
async function start(desk, opts = {}) {
  const server = createServer(desk, opts);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

const BASE = {
  title: 'Login page returns 500',
  description: 'Submitting the login form returns a 500.',
  requester: 'ana@example.com',
};

test('health is open even when a token is configured', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()), { token: 'secret' });
  try {
    const { status, json } = await call('GET', '/health');
    assert.equal(status, 200);
    assert.deepEqual(json, { ok: true });
  } finally {
    await close();
  }
});

test('bearer auth guards every route except health', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()), { token: 'secret' });
  try {
    assert.equal((await call('GET', '/tickets')).status, 401);
    assert.equal((await call('GET', '/tickets', undefined, { authorization: 'Bearer wrong' })).status, 401);
    const ok = await call('GET', '/tickets', undefined, { authorization: 'Bearer secret' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.tickets, []);
  } finally {
    await close();
  }
});

test('create + get round-trips a ticket with live SLA status', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    const created = await call('POST', '/tickets', { ...BASE, priority: 'high', tags: ['login'] });
    assert.equal(created.status, 201);
    assert.equal(created.json.ticket.id, 'TD-1001');
    assert.equal(created.json.ticket.slaStatus.firstResponse, 'on_track');

    const fetched = await call('GET', '/tickets/TD-1001');
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.ticket.title, BASE.title);
    assert.deepEqual(fetched.json.ticket.tags, ['login']);
  } finally {
    await close();
  }
});

test('create validates and returns 400 with the error code', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    const bad = await call('POST', '/tickets', { title: '', description: 'x', requester: 'a@b.c' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.code, 'VALIDATION');
    const missing = await call('GET', '/tickets/TD-9999');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'NOT_FOUND');
  } finally {
    await close();
  }
});

test('list filters by status and free-text query', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    await call('POST', '/tickets', BASE);
    await call('POST', '/tickets', {
      title: 'Export is slow',
      description: 'CSV export is slow.',
      requester: 'bob@example.com',
    });
    await call('PATCH', '/tickets/TD-1001', { status: 'resolved' }, { 'x-actor': 'omar' });
    const open = await call('GET', '/tickets?status=open');
    assert.equal(open.json.tickets.length, 1);
    assert.equal(open.json.tickets[0].id, 'TD-1002');
    const found = await call('GET', '/tickets?q=export');
    assert.equal(found.json.tickets.length, 1);
    assert.equal(found.json.tickets[0].id, 'TD-1002');
  } finally {
    await close();
  }
});

test('PATCH moves status and assigns, with the actor recorded', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    await call('POST', '/tickets', BASE);
    const moved = await call('PATCH', '/tickets/TD-1001', { status: 'in_progress' }, { 'x-actor': 'omar' });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.ticket.status, 'in_progress');
    const assigned = await call('PATCH', '/tickets/TD-1001', { assignee: 'omar' });
    assert.equal(assigned.json.ticket.assignee, 'omar');
    const bad = await call('PATCH', '/tickets/TD-1001', { status: 'open' });
    // in_progress -> open is legal, so use a truly illegal move instead:
    await call('PATCH', '/tickets/TD-1001', { status: 'resolved' });
    const illegal = await call('PATCH', '/tickets/TD-1001', { status: 'in_progress' });
    assert.equal(illegal.status, 400);
    assert.equal(illegal.json.code, 'INVALID_TRANSITION');
    const empty = await call('PATCH', '/tickets/TD-1001', {});
    assert.equal(empty.status, 400);
    assert.equal(empty.json.code, 'VALIDATION');
    void bad;
  } finally {
    await close();
  }
});

test('comments endpoint appends and stamps first response', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    await call('POST', '/tickets', BASE);
    const res = await call('POST', '/tickets/TD-1001/comments', {
      author: 'omar',
      body: 'Reproduced locally.',
    });
    assert.equal(res.status, 201);
    assert.equal(res.json.ticket.comments.length, 1);
    assert.ok(res.json.ticket.firstResponseAt);
    assert.equal(res.json.ticket.slaStatus.firstResponse, 'met');
  } finally {
    await close();
  }
});

test('stats and overdue endpoints reflect the store', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    await call('POST', '/tickets', { ...BASE, priority: 'urgent' });
    const stats = await call('GET', '/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.json.stats.total, 1);
    assert.equal(stats.json.stats.byPriority.urgent, 1);
    const overdue = await call('GET', '/overdue');
    assert.equal(overdue.json.tickets.length, 0);
  } finally {
    await close();
  }
});

test('unknown routes return 404 and bad JSON returns 400', async () => {
  const { call, close } = await start(new TicketDesk(tmpFile()));
  try {
    assert.equal((await call('GET', '/nope')).status, 404);
    // raw malformed JSON via fetch with a hand-built body
    const server = createServer(new TicketDesk(tmpFile()));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const bad = await fetch(`http://127.0.0.1:${port}/tickets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not json',
      });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).code, 'VALIDATION');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await close();
  }
});
