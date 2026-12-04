import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUSES,
  PRIORITIES,
  TRANSITIONS,
  nextStatuses,
  canTransition,
  assertTransition,
  isDone,
} from '../src/lifecycle.js';
import { TicketError } from '../src/errors.js';

test('every status lists its reachable next statuses', () => {
  for (const status of STATUSES) {
    assert.deepEqual(nextStatuses(status).sort(), [...TRANSITIONS[status]].sort());
  }
});

test('open can move to work, wait, resolve or close', () => {
  assert.deepEqual(nextStatuses('open').sort(), [
    'closed',
    'in_progress',
    'pending',
    'resolved',
  ]);
});

test('resolved can only close or reopen', () => {
  assert.deepEqual(nextStatuses('resolved').sort(), ['closed', 'open']);
});

test('closed can only reopen', () => {
  assert.deepEqual(nextStatuses('closed'), ['open']);
});

test('canTransition rejects illegal moves and unknown statuses', () => {
  assert.equal(canTransition('resolved', 'in_progress'), false);
  assert.equal(canTransition('closed', 'pending'), false);
  assert.equal(canTransition('open', 'archived'), false);
  assert.equal(canTransition('archived', 'open'), false);
  assert.equal(canTransition('open', 'in_progress'), true);
});

test('assertTransition throws a coded error on illegal moves', () => {
  assert.throws(() => assertTransition('resolved', 'pending'), (err) => {
    assert.ok(err instanceof TicketError);
    assert.equal(err.code, 'INVALID_TRANSITION');
    assert.match(err.message, /resolved to pending/);
    return true;
  });
});

test('assertTransition accepts a no-op and legal moves', () => {
  assert.doesNotThrow(() => assertTransition('open', 'open'));
  assert.doesNotThrow(() => assertTransition('pending', 'resolved'));
});

test('assertTransition rejects unknown statuses as validation errors', () => {
  assert.throws(() => assertTransition('open', 'done'), (err) => err.code === 'VALIDATION');
  assert.throws(() => assertTransition('done', 'open'), (err) => err.code === 'VALIDATION');
});

test('isDone is true only for resolved and closed', () => {
  assert.equal(isDone('resolved'), true);
  assert.equal(isDone('closed'), true);
  assert.equal(isDone('open'), false);
  assert.equal(isDone('pending'), false);
});

test('priorities are the four expected levels', () => {
  assert.deepEqual(PRIORITIES, ['low', 'medium', 'high', 'urgent']);
});
