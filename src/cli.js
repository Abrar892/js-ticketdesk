#!/usr/bin/env node
/**
 * ticketdesk — the command line interface.
 *
 *   ticketdesk create --title "..." --description "..." --requester a@b.com [--priority high] [--tags a,b]
 *   ticketdesk list [--status open] [--priority high] [--assignee omar] [--tag billing] [--json]
 *   ticketdesk show TD-1001 [--json]
 *   ticketdesk assign TD-1001 --to omar | --to none
 *   ticketdesk status TD-1001 --to in_progress
 *   ticketdesk comment TD-1001 --author omar --body "..." [--internal]
 *   ticketdesk search <query> [--json]
 *   ticketdesk stats [--json]
 *   ticketdesk overdue [--json]
 *   ticketdesk serve [--port 3000] [--token ...]
 *
 * The data file defaults to ~/.ticketdesk/tickets.json and can be moved
 * with --data <path> or TICKETDESK_DATA. `--json` switches list/show/
 * search/stats/overdue to machine-readable output for scripting.
 */
import os from 'node:os';
import path from 'node:path';
import { TicketDesk } from './tickets.js';
import { startServer } from './server.js';
import { TicketError } from './errors.js';
import { slaStatus } from './sla.js';

export const VERSION = '1.0.0';

export function defaultDataFile() {
  if (process.env.TICKETDESK_DATA) return process.env.TICKETDESK_DATA;
  return path.join(os.homedir(), '.ticketdesk', 'tickets.json');
}

const HELP = `ticketdesk ${VERSION} — a tiny helpdesk

Usage: ticketdesk [--data <path>] <command> [options]

Commands:
  create    --title T --description D --requester R [--priority low|medium|high|urgent] [--tags a,b]
  list      [--status S] [--priority P] [--assignee A] [--tag T] [--json]
  show      <id> [--json]
  assign    <id> --to <agent> | --to none
  status    <id> --to <status>
  comment   <id> --author A --body B [--internal]
  search    <query> [--json]
  stats     [--json]
  overdue   [--json]
  serve     [--port N] [--token T] [--host H]
  help

Data file: ${defaultDataFile()} (override with --data or TICKETDESK_DATA)
`;

/** Minimal flag parser: --key value, --key=value, --flag, plus positionals. */
export function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[arg.slice(2)] = argv[i + 1];
        i += 1;
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function need(flags, name) {
  const value = flags[name];
  if (value === undefined || value === true || value === '') {
    throw new TicketError('VALIDATION', `missing required option --${name}`);
  }
  return value;
}

function oneLine(ticket, now = new Date()) {
  const sla = slaStatus(ticket, now);
  const assignee = ticket.assignee ? ` · @${ticket.assignee}` : ' · unassigned';
  const tags = ticket.tags.length ? ` · #${ticket.tags.join(' #')}` : '';
  const flag = sla.breached ? ' !SLA' : sla.firstResponse === 'at_risk' || sla.resolution === 'at_risk' ? ' ~SLA' : '';
  return `${ticket.id} [${ticket.status}] (${ticket.priority}) ${ticket.title} — ${ticket.requester}${assignee}${tags}${flag}`;
}

function showTicket(ticket, now = new Date()) {
  const sla = slaStatus(ticket, now);
  const lines = [
    `${ticket.id} [${ticket.status}] (${ticket.priority})`,
    `Title:       ${ticket.title}`,
    `Requester:   ${ticket.requester}`,
    `Assignee:    ${ticket.assignee ?? 'unassigned'}`,
    `Tags:        ${ticket.tags.join(', ') || '—'}`,
    `Created:     ${ticket.createdAt}`,
    `Updated:     ${ticket.updatedAt}`,
    `First resp:  ${ticket.firstResponseAt ?? '—'} (due ${ticket.sla.firstResponseDue}, ${sla.firstResponse})`,
    `Resolution:  ${ticket.resolvedAt ?? '—'} (due ${ticket.sla.resolutionDue}, ${sla.resolution})`,
    `Description: ${ticket.description}`,
  ];
  if (ticket.comments.length) {
    lines.push('Comments:');
    for (const c of ticket.comments) {
      lines.push(`  #${c.id} ${c.author}${c.internal ? ' (internal)' : ''} at ${c.createdAt}`);
      lines.push(`     ${c.body}`);
    }
  }
  return lines.join('\n');
}

function asJson(out, value) {
  out.write(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Run the CLI. `argv` excludes node and the script path.
 * Returns a process-style exit code; never calls process.exit itself, so
 * tests can drive it in-process. `out`/`err` are writable streams.
 */
export async function runCli(argv, { out = process.stdout, err = process.stderr } = {}) {
  const { flags, positionals } = parseArgs(argv);
  // --data may appear before or after the command; it is never positional.
  const dataFile = flags.data ? String(flags.data) : defaultDataFile();
  const [command, ...rest] = positionals;
  const json = Boolean(flags.json);

  try {
    if (!command || command === 'help' || flags.help) {
      out.write(HELP);
      return 0;
    }
    if (command === 'version' || flags.version) {
      out.write(`ticketdesk ${VERSION}\n`);
      return 0;
    }

    if (command === 'serve') {
      const port = flags.port ? Number(flags.port) : 3000;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new TicketError('VALIDATION', '--port must be an integer between 1 and 65535');
      }
      const token = flags.token ? String(flags.token) : (process.env.TICKETDESK_TOKEN ?? null);
      const host = flags.host ? String(flags.host) : '127.0.0.1';
      const { url } = await startServer({ dataFile, port, token, host });
      out.write(`TicketDesk API listening on ${url}\n`);
      return 0; // the server keeps the process alive
    }

    const desk = new TicketDesk(dataFile);

    switch (command) {
      case 'create': {
        const ticket = desk.createTicket({
          title: need(flags, 'title'),
          description: need(flags, 'description'),
          requester: need(flags, 'requester'),
          priority: flags.priority ? String(flags.priority) : undefined,
          tags: flags.tags ? String(flags.tags).split(',').map((t) => t.trim()).filter(Boolean) : undefined,
        });
        if (json) asJson(out, { ticket });
        else {
          out.write(
            `Created ${ticket.id} — ${ticket.title} (${ticket.priority}, first response due ${ticket.sla.firstResponseDue})\n`,
          );
        }
        return 0;
      }
      case 'list': {
        const tickets = desk.listTickets({
          status: flags.status ? String(flags.status) : undefined,
          priority: flags.priority ? String(flags.priority) : undefined,
          assignee: flags.assignee ? String(flags.assignee) : undefined,
          tag: flags.tag ? String(flags.tag) : undefined,
        });
        if (json) asJson(out, { tickets });
        else if (tickets.length === 0) out.write('No tickets.\n');
        else out.write(`${tickets.map((t) => oneLine(t)).join('\n')}\n`);
        return 0;
      }
      case 'show': {
        const id = rest[0];
        if (!id) throw new TicketError('VALIDATION', 'show needs a ticket id');
        const ticket = desk.getTicket(id);
        if (json) asJson(out, { ticket: { ...ticket, slaStatus: slaStatus(ticket) } });
        else out.write(`${showTicket(ticket)}\n`);
        return 0;
      }
      case 'assign': {
        const id = rest[0];
        if (!id) throw new TicketError('VALIDATION', 'assign needs a ticket id');
        const to = need(flags, 'to');
        const ticket = desk.assign(id, to === 'none' ? null : to, process.env.USER ?? 'cli');
        out.write(`Assigned ${ticket.id} to ${ticket.assignee ?? 'nobody'}.\n`);
        return 0;
      }
      case 'status': {
        const id = rest[0];
        if (!id) throw new TicketError('VALIDATION', 'status needs a ticket id');
        const ticket = desk.setStatus(id, need(flags, 'to'), process.env.USER ?? 'cli');
        out.write(`${ticket.id} is now ${ticket.status}.\n`);
        return 0;
      }
      case 'comment': {
        const id = rest[0];
        if (!id) throw new TicketError('VALIDATION', 'comment needs a ticket id');
        const ticket = desk.addComment(id, {
          author: need(flags, 'author'),
          body: need(flags, 'body'),
          internal: Boolean(flags.internal),
        });
        out.write(`Comment #${ticket.comments.length} added to ${ticket.id}.\n`);
        return 0;
      }
      case 'search': {
        const query = rest.join(' ');
        if (!query) throw new TicketError('VALIDATION', 'search needs a query');
        const tickets = desk.searchTickets(query);
        if (json) asJson(out, { tickets });
        else if (tickets.length === 0) out.write('No tickets match.\n');
        else out.write(`${tickets.map((t) => oneLine(t)).join('\n')}\n`);
        return 0;
      }
      case 'stats': {
        const stats = desk.stats();
        if (json) asJson(out, { stats });
        else {
          out.write(
            [
              `Tickets: ${stats.total} (open work: ${stats.open})`,
              `By status: ${Object.entries(stats.byStatus).map(([k, v]) => `${k}=${v}`).join(', ')}`,
              `By priority: ${Object.entries(stats.byPriority).map(([k, v]) => `${k}=${v}`).join(', ')}`,
              `Overdue: ${stats.overdue} · breached SLA: ${stats.breached} · at risk: ${stats.atRisk}`,
              `Median first response: ${stats.medianFirstResponseMin ?? '—'} min`,
            ].join('\n'),
          );
          out.write('\n');
        }
        return 0;
      }
      case 'overdue': {
        const tickets = desk.overdue();
        if (json) asJson(out, { tickets });
        else if (tickets.length === 0) out.write('Nothing overdue.\n');
        else out.write(`${tickets.map((t) => oneLine(t)).join('\n')}\n`);
        return 0;
      }
      default:
        err.write(`unknown command: ${command}\n`);
        out.write(HELP);
        return 1;
    }
  } catch (e) {
    if (e instanceof TicketError) {
      err.write(`error (${e.code}): ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

import { fileURLToPath } from 'node:url';

const invokedAsScript =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) {
  runCli(process.argv.slice(2)).then((code) => {
    // serve keeps the event loop alive; every other command exits here.
    if (!process.argv.slice(2).includes('serve')) {
      process.exit(code);
    }
  });
}
