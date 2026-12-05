// zod validation for body, params and query. Unknown body fields are stripped, so a client
// cannot smuggle server-owned values (prices, token ids, owners) into a request.
const errors = require("../lib/errors");

const validate = (schema, source = "body") => (req, res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message }));
    throw errors.badRequest("Request validation failed", details, "VALIDATION_FAILED");
  }
  // Express 5 exposes req.query as a getter, so validated values live on req.valid.
  req.valid = { ...(req.valid || {}), [source]: result.data };
  return next();
};

module.exports = validate;
