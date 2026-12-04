/**
 * SLA policy: first-response and resolution targets per priority.
 *
 * Deadlines are computed once, at ticket creation, from the creation time —
 * a ticket's SLA never silently moves because a policy was edited later.
 * A ticket is:
 *   - `met`       once the measured event happened (first response recorded,
 *                 or the ticket resolved) before its deadline;
 *   - `breached`  once the deadline has passed with the event still missing;
 *   - `at_risk`   when less than 25% of the window remains;
 *   - `on_track`  otherwise.
 *
 * "First response" is the first visible agent action: an agent comment, or
 * the ticket leaving `open`. Reopening a resolved ticket does not reset its
 * resolution deadline — the clock keeps running from creation, which is
 * what a requester actually experiences.
 */
import { isPriority, isDone } from './lifecycle.js';
import { validation } from './errors.js';

/** Targets in minutes. */
export const SLA_POLICY = Object.freeze({
  low: Object.freeze({ firstResponse: 480, resolution: 2880 }),
  medium: Object.freeze({ firstResponse: 240, resolution: 1440 }),
  high: Object.freeze({ firstResponse: 60, resolution: 480 }),
  urgent: Object.freeze({ firstResponse: 15, resolution: 240 }),
});

/** Fraction of the window left below which a ticket counts as at risk. */
export const AT_RISK_FRACTION = 0.25;

function minutesAfter(iso, minutes) {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

/**
 * Deadlines for a ticket created at `createdAt` with the given priority.
 * @returns {{ firstResponseDue: string, resolutionDue: string }}
 */
export function computeDeadlines(priority, createdAt) {
  if (!isPriority(priority)) throw validation(`unknown priority: ${priority}`);
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) {
    throw validation(`invalid createdAt: ${createdAt}`);
  }
  const policy = SLA_POLICY[priority];
  return {
    firstResponseDue: minutesAfter(createdAt, policy.firstResponse),
    resolutionDue: minutesAfter(createdAt, policy.resolution),
  };
}

/**
 * Full SLA picture for a ticket, given "now".
 * @param {object} ticket - a ticket record (see tickets.js)
 * @param {Date|string} [now]
 * @returns {{
 *   firstResponse: 'met'|'on_track'|'at_risk'|'breached',
 *   resolution: 'met'|'on_track'|'at_risk'|'breached',
 *   firstResponseDue: string, resolutionDue: string,
 *   firstResponseRemainingMs: number|null, resolutionRemainingMs: number|null,
 *   breached: boolean, overdue: boolean
 * }}
 */
export function slaStatus(ticket, now = new Date()) {
  const nowMs = new Date(now).getTime();
  const { firstResponseDue, resolutionDue } = ticket.sla;
  const resolvedAt = isDone(ticket.status) ? ticket.resolvedAt : null;

  const firstResponse = assess(
    firstResponseDue,
    ticket.firstResponseAt,
    ticket.createdAt,
    nowMs,
  );
  const resolution = assess(resolutionDue, resolvedAt, ticket.createdAt, nowMs);

  return {
    firstResponse,
    resolution,
    firstResponseDue,
    resolutionDue,
    firstResponseRemainingMs: ticket.firstResponseAt
      ? null
      : new Date(firstResponseDue).getTime() - nowMs,
    resolutionRemainingMs: resolvedAt
      ? null
      : new Date(resolutionDue).getTime() - nowMs,
    breached: firstResponse === 'breached' || resolution === 'breached',
    overdue: resolution === 'breached',
  };
}

function assess(dueIso, eventAt, createdAt, nowMs) {
  const due = new Date(dueIso).getTime();
  if (eventAt) {
    return new Date(eventAt).getTime() <= due ? 'met' : 'breached';
  }
  if (nowMs > due) return 'breached';
  const windowMs = due - new Date(createdAt).getTime();
  const remainingMs = due - nowMs;
  return remainingMs <= windowMs * AT_RISK_FRACTION ? 'at_risk' : 'on_track';
}

/** True when the resolution deadline passed while the ticket is still open. */
export function isOverdue(ticket, now = new Date()) {
  if (isDone(ticket.status)) return false;
  return new Date(now).getTime() > new Date(ticket.sla.resolutionDue).getTime();
}
