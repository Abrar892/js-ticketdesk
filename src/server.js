/**
 * HTTP API for TicketDesk, built on node:http only.
 *
 * Routes (all JSON in, JSON out):
 *   GET    /health                 -> { ok: true }
 *   GET    /tickets?status=&priority=&assignee=&tag=&q=
 *   POST   /tickets                { title, description, requester, priority?, tags? }
 *   GET    /tickets/:id            (includes live `sla` status)
 *   PATCH  /tickets/:id            { status? } | { assignee? }  (actor via X-Actor header)
 *   POST   /tickets/:id/comments   { author, body, internal? }
 *   GET    /stats
 *   GET    /overdue
 *
 * Auth: when `opts.token` is set, every route except /health requires
 * `Authorization: Bearer <token>`; without a token the API is open, which
 * is the right default for a local dev server behind no network. Bodies
 * are capped at 1 MB to keep a careless client from exhausting memory.
 *
 * Errors are mapped from TicketError codes: NOT_FOUND -> 404,
 * VALIDATION / INVALID_TRANSITION -> 400, everything else -> 500.
 */
import http from 'node:http';
import { TicketDesk } from './tickets.js';
import { TicketError, CODES } from './errors.js';
import { slaStatus } from './sla.js';

const MAX_BODY_BYTES = 1_000_000;

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new TicketError(CODES.VALIDATION, 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new TicketError(CODES.VALIDATION, 'request body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function withSla(ticket, now = new Date()) {
  return { ...ticket, slaStatus: slaStatus(ticket, now) };
}

export function createServer(desk, opts = {}) {
  const token = opts.token ?? null;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);

      if (url.pathname === '/health' && req.method === 'GET') {
        return send(res, 200, { ok: true });
      }

      if (token) {
        const header = req.headers.authorization ?? '';
        if (header !== `Bearer ${token}`) {
          return send(res, 401, { error: 'unauthorized', code: 'UNAUTHORIZED' });
        }
      }

      const actor = req.headers['x-actor'] || 'api';

      if (parts[0] === 'tickets' && parts.length === 1) {
        if (req.method === 'GET') {
          const tickets = desk.listTickets({
            status: url.searchParams.get('status') ?? undefined,
            priority: url.searchParams.get('priority') ?? undefined,
            assignee: url.searchParams.get('assignee') ?? undefined,
            tag: url.searchParams.get('tag') ?? undefined,
            q: url.searchParams.get('q') ?? undefined,
          });
          return send(res, 200, { tickets: tickets.map((t) => withSla(t)) });
        }
        if (req.method === 'POST') {
          const body = await readBody(req);
          const ticket = desk.createTicket(body);
          return send(res, 201, { ticket: withSla(ticket) });
        }
        return send(res, 405, { error: 'method not allowed', code: 'METHOD_NOT_ALLOWED' });
      }

      if (parts[0] === 'tickets' && parts.length === 2) {
        const id = decodeURIComponent(parts[1]);
        if (req.method === 'GET') {
          return send(res, 200, { ticket: withSla(desk.getTicket(id)) });
        }
        if (req.method === 'PATCH') {
          const body = await readBody(req);
          let ticket;
          if (body.status !== undefined) ticket = desk.setStatus(id, body.status, actor);
          else if (body.assignee !== undefined) ticket = desk.assign(id, body.assignee, actor);
          else {
            throw new TicketError(CODES.VALIDATION, 'PATCH needs status or assignee');
          }
          return send(res, 200, { ticket: withSla(ticket) });
        }
        return send(res, 405, { error: 'method not allowed', code: 'METHOD_NOT_ALLOWED' });
      }

      if (parts[0] === 'tickets' && parts.length === 3 && parts[2] === 'comments') {
        const id = decodeURIComponent(parts[1]);
        if (req.method !== 'POST') {
          return send(res, 405, { error: 'method not allowed', code: 'METHOD_NOT_ALLOWED' });
        }
        const body = await readBody(req);
        const ticket = desk.addComment(id, body);
        return send(res, 201, { ticket: withSla(ticket) });
      }

      if (parts[0] === 'stats' && parts.length === 1 && req.method === 'GET') {
        return send(res, 200, { stats: desk.stats() });
      }

      if (parts[0] === 'overdue' && parts.length === 1 && req.method === 'GET') {
        return send(res, 200, { tickets: desk.overdue().map((t) => withSla(t)) });
      }

      return send(res, 404, { error: 'not found', code: 'NOT_FOUND' });
    } catch (err) {
      if (err instanceof TicketError) {
        const status = err.code === CODES.NOT_FOUND ? 404 : 400;
        return send(res, status, { error: err.message, code: err.code });
      }
      return send(res, 500, { error: 'internal server error', code: 'INTERNAL' });
    }
  });

  return server;
}

/**
 * Start the API server. Resolves with { server, port, url } once listening.
 * Pass port 0 to pick a free port (what the tests do).
 */
export function startServer({ dataFile, port = 3000, token = null, host = '127.0.0.1' } = {}) {
  const desk = new TicketDesk(dataFile);
  const server = createServer(desk, { token });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolve({ server, desk, port: address.port, url: `http://${host}:${address.port}` });
    });
  });
}
