/**
 * TicketDesk service: the use cases of the helpdesk, free of I/O details.
 *
 * A ticket is a plain object:
 *   { id, title, description, requester, priority, status, assignee,
 *     tags, comments, createdAt, updatedAt, firstResponseAt,
 *     resolvedAt, closedAt, sla: { firstResponseDue, resolutionDue } }
 *
 * IDs are sequential (`TD-1001`, `TD-1002`, …) — readable in conversation
 * with a requester, unlike UUIDs. The clock is injectable (`now()`), which
 * is what makes SLA behaviour testable without freezing time globally.
 *
 * Every mutation is recorded in the audit log with the actor and the
 * before/after status, so a ticket's history is reconstructable.
 */
import { JsonStore } from './store.js';
import { STATUSES, isPriority, assertTransition, isDone } from './lifecycle.js';
import { computeDeadlines, slaStatus, isOverdue } from './sla.js';
import { TicketError, CODES, notFound, validation } from './errors.js';

const ID_PREFIX = 'TD-';

function cleanString(value, field, { max = 500 } = {}) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw validation(`${field} must be a non-empty string`);
  }
  if (value.length > max) throw validation(`${field} must be at most ${max} characters`);
  return value.trim();
}

function cleanTags(tags) {
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) throw validation('tags must be an array of strings');
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.trim() === '') {
      throw validation('each tag must be a non-empty string');
    }
    const t = tag.trim().toLowerCase();
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

export class TicketDesk {
  /**
   * @param {string} filePath - path of the JSON database file
   * @param {object} [opts]
   * @param {() => Date} [opts.now] - clock, defaults to real time
   */
  constructor(filePath, opts = {}) {
    this.store = new JsonStore(filePath);
    this.now = opts.now ?? (() => new Date());
  }

  #nextId() {
    this.store.data.seq += 1;
    return `${ID_PREFIX}${this.store.data.seq}`;
  }

  #get(id) {
    const ticket = this.store.data.tickets.find((t) => t.id === id);
    if (!ticket) throw notFound(id);
    return ticket;
  }

  #save(event) {
    this.store.save();
    if (event) this.store.audit(event);
  }

  #touch(ticket, nowIso) {
    ticket.updatedAt = nowIso;
  }

  /**
   * Create a ticket. SLA deadlines are frozen at creation time.
   * @returns {object} the created ticket (a copy)
   */
  createTicket({ title, description, requester, priority = 'medium', tags } = {}) {
    const nowIso = this.now().toISOString();
    const cleanTitle = cleanString(title, 'title', { max: 200 });
    const cleanDescription = cleanString(description, 'description', { max: 5000 });
    const cleanRequester = cleanString(requester, 'requester', { max: 200 });
    if (!isPriority(priority)) throw validation(`unknown priority: ${priority}`);
    const clean = cleanTags(tags);

    const ticket = {
      id: this.#nextId(),
      title: cleanTitle,
      description: cleanDescription,
      requester: cleanRequester,
      priority,
      status: 'open',
      assignee: null,
      tags: clean,
      comments: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      firstResponseAt: null,
      resolvedAt: null,
      closedAt: null,
      sla: computeDeadlines(priority, nowIso),
    };
    this.store.data.tickets.push(ticket);
    this.#save({ type: 'ticket.created', ticket: ticket.id, actor: cleanRequester });
    return structuredClone(ticket);
  }

  /** Get one ticket by id, or throw NOT_FOUND. */
  getTicket(id) {
    return structuredClone(this.#get(id));
  }

  /**
   * List tickets, newest first, with optional filters. All filters combine
   * with AND. `q` is a case-insensitive substring search over title,
   * description, requester and tags.
   */
  listTickets({ status, priority, assignee, tag, q } = {}) {
    if (status !== undefined && !STATUSES.includes(status)) {
      throw validation(`unknown status: ${status}`);
    }
    if (priority !== undefined && !isPriority(priority)) {
      throw validation(`unknown priority: ${priority}`);
    }
    let out = [...this.store.data.tickets];
    if (status) out = out.filter((t) => t.status === status);
    if (priority) out = out.filter((t) => t.priority === priority);
    if (assignee) out = out.filter((t) => t.assignee === assignee);
    if (tag) out = out.filter((t) => t.tags.includes(tag.toLowerCase()));
    if (q) {
      const needle = q.toLowerCase();
      out = out.filter(
        (t) =>
          t.title.toLowerCase().includes(needle) ||
          t.description.toLowerCase().includes(needle) ||
          t.requester.toLowerCase().includes(needle) ||
          t.tags.some((tagName) => tagName.includes(needle)),
      );
    }
    out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return out.map((t) => structuredClone(t));
  }

  /** Free-text search; a thin alias over listTickets for callers. */
  searchTickets(query) {
    if (typeof query !== 'string' || query.trim() === '') {
      throw validation('search query must be a non-empty string');
    }
    return this.listTickets({ q: query.trim() });
  }

  /**
   * Move a ticket through the lifecycle. Records resolvedAt/closedAt and
   * firstResponseAt (leaving `open` counts as a first response).
   */
  setStatus(id, to, actor = 'system') {
    const ticket = this.#get(id);
    assertTransition(ticket.status, to);
    const nowIso = this.now().toISOString();
    const from = ticket.status;
    if (from !== to) {
      if (from === 'open' && ticket.firstResponseAt === null) {
        ticket.firstResponseAt = nowIso;
      }
      ticket.status = to;
      if (isDone(to) && ticket.resolvedAt === null) ticket.resolvedAt = nowIso;
      if (to === 'closed') ticket.closedAt = nowIso;
      if (to === 'open') {
        // Reopening keeps the original SLA deadlines and keeps resolvedAt
        // as the record of the first resolution; clear closedAt only.
        ticket.closedAt = null;
      }
      this.#touch(ticket, nowIso);
      this.#save({ type: 'ticket.status', ticket: id, actor, from, to });
    }
    return structuredClone(ticket);
  }

  /** Assign (or unassign with null) a ticket. Assignment is a first response. */
  assign(id, assignee, actor = 'system') {
    const ticket = this.#get(id);
    if (assignee !== null) {
      assignee = cleanString(assignee, 'assignee', { max: 200 });
    }
    const nowIso = this.now().toISOString();
    if (ticket.firstResponseAt === null) ticket.firstResponseAt = nowIso;
    const from = ticket.assignee;
    ticket.assignee = assignee;
    this.#touch(ticket, nowIso);
    this.#save({ type: 'ticket.assigned', ticket: id, actor, from, to: assignee });
    return structuredClone(ticket);
  }

  /**
   * Add a comment. An agent comment (internal or not) counts as a first
   * response; a requester comment does not. The author is an agent when
   * they are not the ticket's requester.
   */
  addComment(id, { author, body, internal = false } = {}) {
    const ticket = this.#get(id);
    const cleanAuthor = cleanString(author, 'author', { max: 200 });
    const cleanBody = cleanString(body, 'body', { max: 5000 });
    const nowIso = this.now().toISOString();
    const isAgent = cleanAuthor !== ticket.requester;
    if (isAgent && ticket.firstResponseAt === null) {
      ticket.firstResponseAt = nowIso;
    }
    const comment = {
      id: ticket.comments.length + 1,
      author: cleanAuthor,
      body: cleanBody,
      internal: Boolean(internal),
      createdAt: nowIso,
    };
    ticket.comments.push(comment);
    this.#touch(ticket, nowIso);
    this.#save({ type: 'ticket.comment', ticket: id, actor: cleanAuthor });
    return structuredClone(ticket);
  }

  /** Tickets whose resolution deadline has passed while still open. */
  overdue(now = this.now()) {
    return this.store.data.tickets
      .filter((t) => isOverdue(t, now))
      .sort((a, b) => (a.sla.resolutionDue < b.sla.resolutionDue ? -1 : 1))
      .map((t) => structuredClone(t));
  }

  /** Headline numbers for a dashboard: counts plus SLA health. */
  stats(now = this.now()) {
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    const byPriority = { low: 0, medium: 0, high: 0, urgent: 0 };
    let breached = 0;
    let atRisk = 0;
    let firstResponseMinutes = [];

    for (const t of this.store.data.tickets) {
      byStatus[t.status] += 1;
      byPriority[t.priority] += 1;
      const s = slaStatus(t, now);
      if (s.breached) breached += 1;
      else if (s.firstResponse === 'at_risk' || s.resolution === 'at_risk') atRisk += 1;
      if (t.firstResponseAt) {
        firstResponseMinutes.push(
          (new Date(t.firstResponseAt) - new Date(t.createdAt)) / 60_000,
        );
      }
    }

    firstResponseMinutes.sort((a, b) => a - b);
    const medianFirstResponseMin =
      firstResponseMinutes.length === 0
        ? null
        : firstResponseMinutes[Math.floor(firstResponseMinutes.length / 2)];

    return {
      total: this.store.data.tickets.length,
      byStatus,
      byPriority,
      open: byStatus.open + byStatus.in_progress + byStatus.pending,
      overdue: this.overdue(now).length,
      breached,
      atRisk,
      medianFirstResponseMin,
    };
  }

  /** Raw audit trail, oldest first. */
  auditLog() {
    return this.store.readAudit();
  }
}

export { TicketError, CODES };
