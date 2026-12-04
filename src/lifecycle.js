/**
 * Ticket lifecycle: statuses, priorities and the allowed transitions.
 *
 * The state machine is deliberately small and explicit. A ticket is born
 * `open`; an agent picks it up (`in_progress`), may park it while waiting
 * on the requester (`pending`), and closes the loop through `resolved` and
 * finally `closed`. Resolved or closed tickets can be reopened, which is
 * the only way back to `open` — reopening is an explicit act, never a
 * silent side effect of another update.
 */
import { invalidTransition, validation } from './errors.js';

export const STATUSES = Object.freeze([
  'open',
  'in_progress',
  'pending',
  'resolved',
  'closed',
]);

export const PRIORITIES = Object.freeze(['low', 'medium', 'high', 'urgent']);

/** @type {Readonly<Record<string, readonly string[]>>} */
export const TRANSITIONS = Object.freeze({
  open: ['in_progress', 'pending', 'resolved', 'closed'],
  in_progress: ['open', 'pending', 'resolved', 'closed'],
  pending: ['open', 'in_progress', 'resolved', 'closed'],
  resolved: ['open', 'closed'],
  closed: ['open'],
});

/** Terminal in the sense that only an explicit reopen leaves them. */
export const REOPENABLE = Object.freeze(['resolved', 'closed']);

export function isStatus(value) {
  return STATUSES.includes(value);
}

export function isPriority(value) {
  return PRIORITIES.includes(value);
}

/** Statuses a ticket in `from` may move to. Returns a fresh array. */
export function nextStatuses(from) {
  if (!isStatus(from)) throw validation(`unknown status: ${from}`);
  return [...TRANSITIONS[from]];
}

export function canTransition(from, to) {
  if (!isStatus(from) || !isStatus(to)) return false;
  return TRANSITIONS[from].includes(to);
}

/** Throws TicketError(INVALID_TRANSITION) unless the move is legal. */
export function assertTransition(from, to) {
  if (!isStatus(from)) throw validation(`unknown status: ${from}`);
  if (!isStatus(to)) throw validation(`unknown status: ${to}`);
  if (from === to) return; // a no-op status "change" is not an error
  if (!canTransition(from, to)) throw invalidTransition(from, to);
}

/** True once a ticket has reached a state where the requester got an answer. */
export function isDone(status) {
  return status === 'resolved' || status === 'closed';
}
