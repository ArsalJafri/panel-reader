/** An error with a meaning for the client: sent as {error: code} with this status. */
export class HttpError extends Error {
  constructor(status, code, headers = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const badLink = () => new HttpError(400, 'bad-link');
export const badRequest = () => new HttpError(400, 'bad-request');
export const notFound = () => new HttpError(404, 'not-found');
export const blocked = () => new HttpError(403, 'blocked');
// Not 502 or 504: those mean this server is asleep, and a host may put its own page in their place.
export const unreachable = () => new HttpError(424, 'unreachable');
