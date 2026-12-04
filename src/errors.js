/**
 * Domain errors for TicketDesk.
 *
 * Every failure the service can report is a TicketError with a stable machine
 * readable `code`, so the CLI and the HTTP API can map it to an exit code or
 * status without string matching.
 */
export class TicketError extends Error {
  /**
   * @param {string} code - one of the CODES below
   * @param {string} message - human readable detail
   */
  constructor(code, message) {
    super(message);
    this.name = 'TicketError';
    this.code = code;
  }
}

export const CODES = Object.freeze({
  NOT_FOUND: 'NOT_FOUND',
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  VALIDATION: 'VALIDATION',
  DUPLICATE: 'DUPLICATE',
  STORE: 'STORE',
});

export function notFound(id) {
  return new TicketError(CODES.NOT_FOUND, `ticket ${id} not found`);
}

export function invalidTransition(from, to) {
  return new TicketError(
    CODES.INVALID_TRANSITION,
    `cannot move ticket from ${from} to ${to}`,
  );
}

export function validation(message) {
  return new TicketError(CODES.VALIDATION, message);
}
