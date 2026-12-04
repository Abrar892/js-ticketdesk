# TicketDesk

A tiny helpdesk for small teams: tickets with a real lifecycle, SLA tracking
per priority, assignment, comments, search, and a small HTTP API — in one
zero-dependency Node.js package. No database server, no framework, no build
step. Data lives in a single JSON file next to an append-only audit log.

## Why this exists

Most helpdesk tools are either a SaaS subscription or a weekend toy with no
state machine. TicketDesk is the middle ground: a ticket can only move
through legal transitions, every deadline is frozen at creation time so an
SLA can never be quietly rewritten, and every mutation is written to an
audit trail. It is small enough to read in an afternoon and strict enough
to trust with real requesters.

## Design decisions

- **Explicit state machine, not stringly status.** Statuses are
  `open → in_progress → pending → resolved → closed`, with reopening as the
  only way back. Illegal moves fail with a coded error instead of silently
  corrupting a ticket's history.
- **SLA deadlines are frozen at creation.** First-response and resolution
  targets depend only on priority (urgent: 15 min / 4 h; high: 1 h / 8 h;
  medium: 4 h / 24 h; low: 8 h / 48 h). Reopening a ticket never resets its
  clock — the requester's wait is what it is.
- **Atomic JSON store.** Every save writes a temp file and renames it over
  the database, so a crash mid-write cannot leave a half-written file. The
  audit log is separate append-only JSONL, so history survives even if the
  store is replaced.
- **First response means an agent acted.** A requester adding "any update?"
  does not stop the SLA clock; an agent comment, an assignment, or the
  ticket leaving `open` does.
- **Zero dependencies.** Node's `http`, `fs` and `node:test` are the whole
  stack, which is also why the test suite runs in under two seconds.

## Install

Requires Node.js 18 or newer.

```bash
git clone https://github.com/Abrar892/js-ticketdesk.git
cd js-ticketdesk
# no install step — there are no dependencies
```

## CLI

```bash
# Create a ticket (SLA deadlines are computed from the priority)
node src/cli.js create \
  --title "Login page returns 500" \
  --description "Submitting the form returns a 500 after 2s." \
  --requester ana@example.com \
  --priority high --tags login,sso

# Work it
node src/cli.js assign TD-1001 --to omar
node src/cli.js status TD-1001 --to in_progress
node src/cli.js comment TD-1001 --author omar --body "Reproduced locally." --internal
node src/cli.js status TD-1001 --to resolved

# Find things
node src/cli.js list --status open --priority high
node src/cli.js search sso
node src/cli.js show TD-1001
node src/cli.js overdue
node src/cli.js stats
```

Add `--json` to `list`, `show`, `search`, `stats` or `overdue` for
machine-readable output. Data lives in `~/.ticketdesk/tickets.json` by
default; move it with `--data <path>` or `TICKETDESK_DATA`.

## HTTP API

```bash
node src/cli.js serve --port 3000
# with auth: TICKETDESK_TOKEN=secret node src/cli.js serve --port 3000
```

| Method | Route | Description |
| ------ | ----- | ----------- |
| GET | `/health` | Liveness probe (always open, even with a token) |
| GET | `/tickets?status=&priority=&assignee=&tag=&q=` | List, newest first |
| POST | `/tickets` | Create (`title`, `description`, `requester`, `priority?`, `tags?`) |
| GET | `/tickets/:id` | One ticket, with live `slaStatus` |
| PATCH | `/tickets/:id` | `{ "status": ... }` or `{ "assignee": ... }` |
| POST | `/tickets/:id/comments` | `{ "author", "body", "internal"? }` |
| GET | `/stats` | Counts by status/priority, SLA health |
| GET | `/overdue` | Tickets past their resolution deadline |

With `TICKETDESK_TOKEN` set, every route except `/health` requires
`Authorization: Bearer <token>`. The acting user is read from the
`X-Actor` header and recorded in the audit log.

Every ticket in API responses carries a live `slaStatus` block:
`firstResponse` / `resolution` are one of `met`, `on_track`, `at_risk`
(under 25% of the window left) or `breached`, plus the remaining
milliseconds and the `breached` / `overdue` flags.

## Tests

```bash
npm test   # node --test, 61 tests, no dependencies to install
```

The suite covers the state machine, SLA arithmetic (including reopening and
late responses), the atomic store and audit log, the service layer with a
controllable clock, the HTTP API (including auth and malformed bodies), and
the CLI end to end — including a real spawned process.

## Project layout

```
src/
  errors.js     coded TicketError used by CLI and API alike
  lifecycle.js  statuses, priorities, allowed transitions
  sla.js        per-priority targets, deadline + breach arithmetic
  store.js      atomic JSON store + append-only JSONL audit log
  tickets.js    TicketDesk service: create / move / assign / comment / search / stats
  server.js     node:http API with optional bearer auth
  cli.js        ticketdesk command line
tests/          node:test suites, one per module
```

## License

MIT — see [LICENSE](LICENSE).
