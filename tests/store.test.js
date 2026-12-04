import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.js';
import { TicketError } from '../src/errors.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ticketdesk-store-'));
}

test('creates the file with initial data when missing', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'db.json');
  const store = new JsonStore(file, { seq: 1000, tickets: [] });
  assert.deepEqual(store.data, { seq: 1000, tickets: [] });
  assert.ok(fs.existsSync(file));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { seq: 1000, tickets: [] });
});

test('loads existing data and persists mutations atomically', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'db.json');
  const store = new JsonStore(file);
  store.data.tickets.push({ id: 'TD-1001' });
  store.save();
  assert.ok(!fs.existsSync(`${file}.tmp`), 'no temp file left behind');

  const reopened = new JsonStore(file);
  assert.deepEqual(reopened.data.tickets, [{ id: 'TD-1001' }]);
});

test('corrupt JSON raises a coded STORE error', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, '{not json', 'utf8');
  assert.throws(() => new JsonStore(file), (err) => {
    assert.ok(err instanceof TicketError);
    assert.equal(err.code, 'STORE');
    return true;
  });
});

test('audit log appends events and reads them back in order', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'db.json');
  const store = new JsonStore(file);
  assert.deepEqual(store.readAudit(), []);
  store.audit({ type: 'ticket.created', ticket: 'TD-1001' });
  store.audit({ type: 'ticket.status', ticket: 'TD-1001', from: 'open', to: 'resolved' });
  const events = store.readAudit();
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'ticket.created');
  assert.equal(events[1].to, 'resolved');
  assert.ok(events[0].at);
  assert.ok(fs.existsSync(path.join(dir, 'audit.jsonl')));
});
