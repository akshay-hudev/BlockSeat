// One error shape for the whole API:
//   { "error": { "code": "PRICE_ABOVE_CAP", "message": "...", "details": {...} }, "requestId": "..." }
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const make = (status, defaultCode) => (message, details, code = defaultCode) =>
  new AppError(status, code, message, details);

module.exports = {
  AppError,
  badRequest: make(400, "BAD_REQUEST"),
  unauthenticated: make(401, "UNAUTHENTICATED"),
  forbidden: make(403, "FORBIDDEN"),
  notFound: make(404, "NOT_FOUND"),
  conflict: make(409, "CONFLICT"),
  unprocessable: make(422, "UNPROCESSABLE"),
  tooManyRequests: make(429, "RATE_LIMITED"),
  badGateway: make(502, "UPSTREAM_ERROR"),
  unavailable: make(503, "UNAVAILABLE"),
};
