// Converts every failure into the standard error body. Unexpected errors are logged with the
// request id and returned as a generic 500, so stack traces and internals never reach clients.
const { AppError } = require("../lib/errors");

const notFoundHandler = (req, res, next) =>
  next(new AppError(404, "NOT_FOUND", `No route for ${req.method} ${req.path}`));

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  let error = err;
  if (!(error instanceof AppError)) {
    if (err.type === "entity.parse.failed") {
      error = new AppError(400, "INVALID_JSON", "Request body is not valid JSON");
    } else if (err.type === "entity.too.large") {
      error = new AppError(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    } else if (err.code === 11000) {
      error = new AppError(409, "CONFLICT", "A record with these values already exists");
    } else {
      req.log?.error({ err }, "unhandled error");
      error = new AppError(500, "INTERNAL", "Something went wrong. Please try again.");
    }
  }
  if (error.code === "RATE_LIMITED" || error.status === 429) {
    const retry = error.details?.retryAfterSeconds;
    if (retry) res.set("Retry-After", String(retry));
  }
  res.status(error.status).json({
    error: { code: error.code, message: error.message, ...(error.details !== undefined && { details: error.details }) },
    requestId: req.id,
  });
};

module.exports = { notFoundHandler, errorHandler };
