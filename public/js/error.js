export class ApiError extends Error {
  /** @param {string} code the server's error code, or 'offline' / 'server-error' / 'signed-out' / 'library-closed' */
  constructor(code, status = 0) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.reason = code;
    this.status = status;
  }
}
