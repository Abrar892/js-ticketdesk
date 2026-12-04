import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TicketDesk } from '../src/tickets.js';
import { TicketError } from '../src/errors.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketdesk-'));
  return path.join(dir, 'db.json');
}

/** A desk whose clock the test controls. */
function deskAt(iso) {
  let now = new Date(iso);
  const desk = new TicketDesk(tmpFile(), { now: () => now });
  return { desk, setNow: (next) => { now = new Date(next); } };
}

const BASE = {
  title: 'Login page returns 500',
  description: 'Submitting the login form returns a 500 after 2s.',
  requester: 'ana@example.com',
};

test('create assigns sequential ids and freezes SLA deadlines', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const a = desk.createTicket({ ...BASE, priority: 'urgent' });
  const b = desk.createTicket({ ...BASE, title: 'Second ticket' });
  assert.equal(a.id, 'TD-1001');
  assert.equal(b.id, 'TD-1002');
  assert.equal(a.status, 'open');
  assert.equal(a.assignee, null);
  assert.equal(a.sla.firstResponseDue, '2026-12-04T10:15:00.000Z');
  assert.equal(a.sla.resolutionDue, '2026-12-04T14:00:00.000Z');
  assert.equal(a.firstResponseAt, null);
});

test('create validates input and rejects bad priority', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  assert.throws(() => desk.createTicket({ ...BASE, title: '  ' }), /title/);
  assert.throws(() => desk.createTicket({ ...BASE, requester: '' }), /requester/);
  assert.throws(() => desk.createTicket({ ...BASE, priority: 'critical' }), /unknown priority/);
  assert.throws(() => desk.createTicket({ ...BASE, tags: 'billing' }), /tags must be an array/);
});

test('tags are lowercased and deduplicated', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket({ ...BASE, tags: ['Billing', 'billing', ' Login '] });
  assert.deepEqual(t.tags, ['billing', 'login']);
});

test('getTicket throws NOT_FOUND for unknown ids', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  assert.throws(() => desk.getTicket('TD-9999'), (err) => {
    assert.ok(err instanceof TicketError);
    assert.equal(err.code, 'NOT_FOUND');
    return true;
  });
});

test('returned tickets are copies: mutating them does not corrupt the store', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  t.title = 'tampered';
  assert.equal(desk.getTicket(t.id).title, BASE.title);
});

test('setStatus walks the lifecycle and stamps resolvedAt', () => {
  const { desk, setNow } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  setNow('2026-12-04T10:30:00.000Z');
  const moved = desk.setStatus(t.id, 'in_progress', 'omar');
  assert.equal(moved.status, 'in_progress');
  assert.equal(moved.firstResponseAt, '2026-12-04T10:30:00.000Z');
  setNow('2026-12-04T11:00:00.000Z');
  const resolved = desk.setStatus(t.id, 'resolved', 'omar');
  assert.equal(resolved.resolvedAt, '2026-12-04T11:00:00.000Z');
});

test('setStatus rejects illegal transitions with a coded error', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  desk.setStatus(t.id, 'resolved');
  assert.throws(() => desk.setStatus(t.id, 'in_progress'), (err) => {
    assert.equal(err.code, 'INVALID_TRANSITION');
    return true;
  });
});

test('reopening a resolved ticket clears closedAt but keeps deadlines', () => {
  const { desk, setNow } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  desk.setStatus(t.id, 'resolved');
  setNow('2026-12-04T12:00:00.000Z');
  desk.setStatus(t.id, 'closed');
  assert.equal(desk.getTicket(t.id).closedAt, '2026-12-04T12:00:00.000Z');
  setNow('2026-12-04T13:00:00.000Z');
  const reopened = desk.setStatus(t.id, 'open');
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.closedAt, null);
  assert.equal(reopened.sla.resolutionDue, '2026-12-05T10:00:00.000Z');
});

test('assign sets the assignee and counts as a first response', () => {
  const { desk, setNow } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  setNow('2026-12-04T10:20:00.000Z');
  const assigned = desk.assign(t.id, 'omar', 'lead');
  assert.equal(assigned.assignee, 'omar');
  assert.equal(assigned.firstResponseAt, '2026-12-04T10:20:00.000Z');
  const unassigned = desk.assign(t.id, null, 'lead');
  assert.equal(unassigned.assignee, null);
});

test('agent comments count as first response, requester comments do not', () => {
  const { desk, setNow } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  setNow('2026-12-04T10:10:00.000Z');
  const afterRequester = desk.addComment(t.id, {
    author: 'ana@example.com',
    body: 'Any update?',
  });
  assert.equal(afterRequester.firstResponseAt, null);
  assert.equal(afterRequester.comments.length, 1);
  setNow('2026-12-04T10:15:00.000Z');
  const afterAgent = desk.addComment(t.id, {
    author: 'omar',
    body: 'Looking into it.',
    internal: true,
  });
  assert.equal(afterAgent.firstResponseAt, '2026-12-04T10:15:00.000Z');
  assert.equal(afterAgent.comments[1].internal, true);
  assert.equal(afterAgent.comments[1].id, 2);
});

test('listTickets filters combine and sort newest first', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const a = desk.createTicket({ ...BASE, priority: 'low', tags: ['billing'] });
  const b = desk.createTicket({ ...BASE, title: 'Crash on export', priority: 'high', tags: ['export'] });
  desk.assign(b.id, 'omar');
  desk.setStatus(a.id, 'resolved');
  assert.deepEqual(desk.listTickets({ status: 'open' }).map((t) => t.id), [b.id]);
  assert.deepEqual(desk.listTickets({ priority: 'high' }).map((t) => t.id), [b.id]);
  assert.deepEqual(desk.listTickets({ assignee: 'omar' }).map((t) => t.id), [b.id]);
  assert.deepEqual(desk.listTickets({ tag: 'BILLING' }).map((t) => t.id), [a.id]);
  assert.equal(desk.listTickets().length, 2);
  assert.throws(() => desk.listTickets({ status: 'done' }), /unknown status/);
});

test('searchTickets matches title, description, requester and tags', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const a = desk.createTicket({ ...BASE, tags: ['sso'] });
  desk.createTicket({
    title: 'Export is slow',
    description: 'CSV export takes over a minute for large accounts.',
    requester: 'bob@example.com',
  });
  assert.deepEqual(desk.searchTickets('LOGIN').map((t) => t.id), [a.id]);
  assert.deepEqual(desk.searchTickets('sso').map((t) => t.id), [a.id]);
  assert.deepEqual(desk.searchTickets('bob@').length, 1);
  assert.deepEqual(desk.searchTickets('no-such-thing'), []);
  assert.throws(() => desk.searchTickets('   '), /non-empty string/);
});

test('overdue lists only unresolved tickets past their resolution deadline', () => {
  const { desk, setNow } = deskAt('2026-12-04T10:00:00.000Z');
  const a = desk.createTicket({ ...BASE, priority: 'urgent' }); // due 14:00
  const b = desk.createTicket({ ...BASE, title: 'Low priority ask', priority: 'low' }); // due +2d
  desk.setStatus(b.id, 'resolved');
  setNow('2026-12-04T15:00:00.000Z');
  assert.deepEqual(desk.overdue().map((t) => t.id), [a.id]);
});

test('stats counts by status and priority, SLA health and median response', () => {
  const { desk, setNow } = deskAt('2026-12-04T10:00:00.000Z');
  const a = desk.createTicket({ ...BASE, priority: 'urgent' });
  desk.createTicket({ ...BASE, title: 'Second', priority: 'low' });
  setNow('2026-12-04T10:10:00.000Z'); // inside the urgent 15-minute first-response window
  desk.addComment(a.id, { author: 'omar', body: 'On it.' });
  const s = desk.stats();
  assert.equal(s.total, 2);
  assert.equal(s.byStatus.open, 2);
  assert.equal(s.byPriority.urgent, 1);
  assert.equal(s.byPriority.low, 1);
  assert.equal(s.open, 2);
  assert.equal(s.medianFirstResponseMin, 10);
  assert.equal(s.breached, 0);

  // move past the urgent resolution deadline (14:00) with it still open
  setNow('2026-12-04T15:00:00.000Z');
  const late = desk.stats();
  assert.equal(late.overdue, 1);
  assert.equal(late.breached, 1);
});

test('mutations are written to disk and survive a reopen', () => {
  const file = tmpFile();
  const desk = new TicketDesk(file);
  const t = desk.createTicket(BASE);
  desk.setStatus(t.id, 'in_progress', 'omar');
  const reopened = new TicketDesk(file);
  const found = reopened.getTicket(t.id);
  assert.equal(found.status, 'in_progress');
  assert.equal(found.id, 'TD-1001');
});

test('audit log records creates, status changes, assignments and comments', () => {
  const { desk } = deskAt('2026-12-04T10:00:00.000Z');
  const t = desk.createTicket(BASE);
  desk.assign(t.id, 'omar', 'lead');
  desk.setStatus(t.id, 'in_progress', 'omar');
  desk.addComment(t.id, { author: 'omar', body: 'Investigating.' });
  const events = desk.auditLog();
  assert.deepEqual(
    events.map((e) => e.type),
    ['ticket.created', 'ticket.assigned', 'ticket.status', 'ticket.comment'],
  );
  assert.equal(events[2].from, 'open');
  assert.equal(events[2].to, 'in_progress');
});
