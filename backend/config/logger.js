// Structured JSON logging. Request logs carry a request id that is echoed in the
// x-request-id response header and in every error body.
const crypto = require("crypto");
const pino = require("pino");
const pinoHttp = require("pino-http");

const defaultLevel = process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info");

const logger = pino({
  level: defaultLevel,
  base: { service: "blockseat-api" },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers[\"x-blockseat-queue-pass\"]",
      "*.otp",
      "*.code",
      "*.privateKey",
      "*.encryptedPrivateKey",
    ],
    censor: "[redacted]",
  },
});

const REQUEST_ID_PATTERN = /^[\w-]{8,64}$/;

const httpLogger = pinoHttp({
  logger,
  genReqId(req, res) {
    const incoming = req.headers["x-request-id"];
    const id = typeof incoming === "string" && REQUEST_ID_PATTERN.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader("x-request-id", id);
    return id;
  },
  customLogLevel(req, res, err) {
    if (err || res.statusCode >= 500) return "error";
    if (res.statusCode >= 400) return "warn";
    return "info";
  },
  autoLogging: { ignore: (req) => req.url === "/health" },
  serializers: {
    // ip is Express's req.ip, which honours TRUST_PROXY_HOPS; logging it makes the proxy setting checkable.
    req: (req) => ({ id: req.id, method: req.method, url: req.url, ip: req.raw?.ip }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

module.exports = { logger, httpLogger };
