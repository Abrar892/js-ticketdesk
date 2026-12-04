/**
 * Persistence: an atomic JSON store plus an append-only audit log.
 *
 * The store is a single JSON file holding `{ seq, tickets }`. Every save
 * writes to a sibling `.tmp` file and renames it over the real file, so a
 * crash mid-write can never leave a half-written database behind — the
 * rename is the commit point. The audit log is a separate JSONL file:
 * one line per event, appended, never rewritten, so history survives even
 * if the store file is replaced.
 *
 * The store keeps an in-memory copy and writes through on every mutation,
 * which is the right trade for a single-process helpdesk: reads are free,
 * and the on-disk file is always the truth.
 */
import fs from 'node:fs';
import path from 'node:path';
import { TicketError, CODES } from './errors.js';

export class JsonStore {
  /**
   * @param {string} filePath - path of the JSON database file
   * @param {object} [initial] - value written when the file does not exist yet
   */
  constructor(filePath, initial = { seq: 1000, tickets: [] }) {
    this.filePath = filePath;
    this.auditPath = path.join(path.dirname(filePath), 'audit.jsonl');
    this.initial = initial;
    this.data = this.#load();
  }

  #load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        throw new TicketError(CODES.STORE, `corrupt store file: ${this.filePath}`);
      }
      return parsed;
    } catch (err) {
      if (err instanceof TicketError) throw err;
      if (err.code === 'ENOENT') {
        const fresh = structuredClone(this.initial);
        this.#writeFile(fresh);
        return fresh;
      }
      if (err instanceof SyntaxError) {
        throw new TicketError(CODES.STORE, `corrupt store file (bad JSON): ${this.filePath}`);
      }
      throw err;
    }
  }

  /** Rewrite the whole database atomically (temp file + rename). */
  save() {
    this.#writeFile(this.data);
  }

  #writeFile(data) {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  /** Append one audit event (JSONL). Never throws for a missing directory. */
  audit(event) {
    const dir = path.dirname(this.auditPath);
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ at: new Date().toISOString(), ...event });
    fs.appendFileSync(this.auditPath, `${line}\n`, 'utf8');
  }

  /** Read back every audit event, oldest first. Returns [] if none exist. */
  readAudit() {
    try {
      const raw = fs.readFileSync(this.auditPath, 'utf8');
      return raw
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }
}
