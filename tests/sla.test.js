import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SLA_POLICY,
  computeDeadlines,
  slaStatus,
  isOverdue,
} from '../src/sla.js';

const CREATED = '2026-12-04T10:00:00.000Z';

function ticket(overrides = {}) {
  const priority = overrides.priority ?? 'medium';
  return {
    id: 'TD-1001',
    status: 'open',
    priority,
    createdAt: CREATED,
    firstResponseAt: null,
    resolvedAt: null,
    sla: computeDeadlines(priority, CREATED),
    ...overrides,
  };
}

test('deadlines follow the per-priority policy', () => {
  // medium: first response 240 min, resolution 1440 min (24 h)
  const d = computeDeadlines('medium', CREATED);
  assert.equal(d.firstResponseDue, '2026-12-04T14:00:00.000Z');
  assert.equal(d.resolutionDue, '2026-12-05T10:00:00.000Z');

  // urgent: 15 min / 240 min
  const u = computeDeadlines('urgent', CREATED);
  assert.equal(u.firstResponseDue, '2026-12-04T10:15:00.000Z');
  assert.equal(u.resolutionDue, '2026-12-04T14:00:00.000Z');
});

test('policy targets are strictly tighter for higher priorities', () => {
  const order = ['low', 'medium', 'high', 'urgent'];
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(SLA_POLICY[order[i]].firstResponse < SLA_POLICY[order[i - 1]].firstResponse);
    assert.ok(SLA_POLICY[order[i]].resolution < SLA_POLICY[order[i - 1]].resolution);
  }
});

test('computeDeadlines rejects unknown priorities and bad dates', () => {
  assert.throws(() => computeDeadlines('critical', CREATED), /unknown priority/);
  assert.throws(() => computeDeadlines('medium', 'not-a-date'), /invalid createdAt/);
});

test('fresh ticket is on_track for both deadlines', () => {
  const s = slaStatus(ticket(), new Date('2026-12-04T11:00:00.000Z'));
  assert.equal(s.firstResponse, 'on_track');
  assert.equal(s.resolution, 'on_track');
  assert.equal(s.breached, false);
  assert.equal(s.overdue, false);
  assert.equal(s.firstResponseRemainingMs, 3 * 60 * 60 * 1000);
});

test('ticket becomes at_risk inside the last quarter of a window', () => {
  // medium first-response window is 4 h; at 13:30 only 30 min (12.5%) remain
  const s = slaStatus(ticket(), new Date('2026-12-04T13:30:00.000Z'));
  assert.equal(s.firstResponse, 'at_risk');
  assert.equal(s.resolution, 'on_track'); // 24 h window, plenty left
});

test('first response recorded before the deadline is met', () => {
  const s = slaStatus(
    ticket({ firstResponseAt: '2026-12-04T12:00:00.000Z' }),
    new Date('2026-12-04T13:00:00.000Z'),
  );
  assert.equal(s.firstResponse, 'met');
  assert.equal(s.firstResponseRemainingMs, null);
});

test('first response recorded after the deadline is breached', () => {
  const s = slaStatus(
    ticket({ firstResponseAt: '2026-12-04T15:00:00.000Z' }),
    new Date('2026-12-04T16:00:00.000Z'),
  );
  assert.equal(s.firstResponse, 'breached');
  assert.equal(s.breached, true);
});

test('unanswered ticket past its first-response deadline is breached', () => {
  const s = slaStatus(ticket(), new Date('2026-12-04T15:00:00.000Z'));
  assert.equal(s.firstResponse, 'breached');
  assert.equal(s.resolution, 'on_track');
  assert.equal(s.overdue, false); // resolution deadline not yet passed
});

test('unresolved ticket past its resolution deadline is overdue', () => {
  const s = slaStatus(ticket(), new Date('2026-12-06T10:00:01.000Z'));
  assert.equal(s.resolution, 'breached');
  assert.equal(s.breached, true);
  assert.equal(s.overdue, true);
  assert.equal(isOverdue(ticket(), new Date('2026-12-06T10:00:01.000Z')), true);
});

test('resolved ticket measures resolution against resolvedAt, not now', () => {
  const s = slaStatus(
    ticket({ status: 'resolved', resolvedAt: '2026-12-04T20:00:00.000Z' }),
    new Date('2026-12-10T00:00:00.000Z'),
  );
  assert.equal(s.resolution, 'met');
  assert.equal(s.overdue, false);
  assert.equal(isOverdue(ticket({ status: 'resolved' })), false);
});

test('reopened ticket keeps its original deadlines', () => {
  // resolved late (breached), then reopened: resolution still breached
  const s = slaStatus(
    ticket({ status: 'open', resolvedAt: null }),
    new Date('2026-12-06T00:00:00.000Z'),
  );
  assert.equal(s.resolution, 'breached');
});
