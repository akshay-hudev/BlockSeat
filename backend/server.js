// Process entry point: validate config, connect to MongoDB, wire real dependencies, serve,
// and shut down cleanly on SIGTERM (Render and most platforms send it before stopping).
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });

const { loadConfig, ConfigError } = require("./config/env");
const { logger } = require("./config/logger");

let config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    logger.fatal({ issues: error.issues }, "invalid configuration; refusing to start");
    process.exit(1);
  }
  throw error;
}

const { connectDB, disconnectDB } = require("./config/db");
const { createApp } = require("./app");
const { createChainService } = require("./services/chain");
const { createPaymentService } = require("./services/payments");
const { createReconciler } = require("./services/reconciler");

async function main() {
  await connectDB(config.mongoUri);
  const chain = createChainService(config.chain);
  const payments = createPaymentService(config.razorpay);
  const app = createApp({ config, chain, payments });

  const { orders, resale } = app.locals.deps;
  const reconciler = createReconciler({ orders, resale, payments, logger, intervalMs: config.reconcileIntervalMs });
  reconciler.start();

  if (config.otp.provider === "demo") {
    logger.warn("OTP_PROVIDER=demo: login codes are shown in the browser and phone ownership is NOT verified");
  }

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.env, operator: chain.operatorAddress }, "BlockSeat API listening");
  });

  const shutdown = (signal) => {
    logger.info({ signal }, "shutting down");
    reconciler.stop();
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  logger.fatal({ err: error }, "failed to start");
  process.exit(1);
});
