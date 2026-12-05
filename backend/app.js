// Builds the Express application from explicit dependencies, so tests can run the real HTTP
// stack against an in-memory database, a fake chain and a fake payment provider.
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const { httpLogger, logger } = require("./config/logger");
const { createAuth } = require("./middleware/auth");
const { createRateLimiters } = require("./middleware/rateLimiter");
const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");
const { createWalletService } = require("./services/wallets");
const { createOtpService } = require("./services/otp/otpService");
const { createOtpProvider } = require("./services/otp/providers");
const { createQrTokenService } = require("./services/qrTokens");
const { createEventService } = require("./services/events");
const { createOrderService } = require("./services/orders");
const { createResaleService } = require("./services/resale");

function createApp({ config, chain, payments, otpProvider }) {
  const auth = createAuth({ jwtSecret: config.jwtSecret });
  const limiters = createRateLimiters();
  const wallets = createWalletService({ encryptionKey: config.walletEncryptionKey });
  const otp = createOtpService({ hmacSecret: config.otp.hmacSecret, provider: otpProvider || createOtpProvider(config.otp) });
  const qrTokens = createQrTokenService({ secret: config.qrTokenSecret, ttlSeconds: config.qrTokenTtlSeconds });
  const events = createEventService({ chain });
  const orders = createOrderService({ chain, payments, seatHoldMinutes: config.seatHoldMinutes });
  const resale = createResaleService({ chain, payments, wallets });
  const deps = { config, auth, limiters, chain, payments, otp, wallets, qrTokens, events, orders, resale, logger };

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxyHops);

  app.use(httpLogger);
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => callback(null, !origin || config.corsOrigins.includes(origin)),
      methods: ["GET", "POST", "PATCH", "DELETE"],
      allowedHeaders: ["Authorization", "Content-Type", "X-BlockSeat-Queue-Pass", "X-Request-Id"],
      exposedHeaders: ["X-Request-Id", "Retry-After"],
      maxAge: 600,
    })
  );

  app.use(require("./routes/health")(deps));
  // Webhooks need the raw body for signature verification, so they are mounted before express.json().
  app.use("/webhooks", require("./routes/webhooks")(deps));

  app.use(limiters.global);
  app.use(express.json({ limit: "32kb" }));

  app.use("/config", require("./routes/meta")(deps));
  app.use("/auth", require("./routes/auth")(deps));
  app.use("/events", require("./routes/events")(deps));
  app.use("/queue", require("./routes/queue")(deps));
  app.use("/orders", require("./routes/orders")(deps));
  app.use("/tickets", require("./routes/tickets")(deps));
  app.use("/resale", require("./routes/resale")(deps));
  app.use("/gate", require("./routes/gate")(deps));
  app.use("/admin", require("./routes/admin")(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);

  app.locals.deps = deps;
  return app;
}

module.exports = { createApp };
