// Rate limits. Keys combine the client IP with the phone number or user where that matters,
// so one abusive client cannot lock out everyone behind the same NAT.
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const errors = require("../lib/errors");

const handler = (req, res, next, options) =>
  next(
    errors.tooManyRequests("Too many requests. Please slow down.", {
      retryAfterSeconds: Math.ceil(options.windowMs / 1000),
    })
  );

const limiter = (windowMs, limit, keyGenerator) =>
  rateLimit({ windowMs, limit, standardHeaders: "draft-8", legacyHeaders: false, handler, ...(keyGenerator && { keyGenerator }) });

const ip = (req) => ipKeyGenerator(req.ip);
const byIpAndPhone = (req) => `${ip(req)}:${String(req.body?.phone || "")}`;
const byUser = (req) => req.user?.bstId || ip(req);

function createRateLimiters() {
  return {
    global: limiter(60 * 1000, 300),
    otpRequest: limiter(15 * 60 * 1000, 5, byIpAndPhone),
    otpRequestPerIp: limiter(60 * 60 * 1000, 30),
    otpVerify: limiter(15 * 60 * 1000, 10, byIpAndPhone),
    checkout: limiter(60 * 1000, 20, byUser),
    qr: limiter(60 * 1000, 30, byUser),
    gate: limiter(60 * 1000, 120, byUser),
    publicLookup: limiter(60 * 1000, 60),
  };
}

module.exports = { createRateLimiters };
