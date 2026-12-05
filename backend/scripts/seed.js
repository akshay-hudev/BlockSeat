// Creates demo events in MongoDB and on-chain. Safe to re-run: existing events are skipped and a
// partially created event is completed. This sends real transactions to CHAIN_RPC_URL, so run it
// against a local Hardhat node or a testnet you intend to use.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

const { loadConfig } = require("../config/env");
const { logger } = require("../config/logger");
const { connectDB, disconnectDB } = require("../config/db");
const { createChainService } = require("../services/chain");
const { createEventService } = require("../services/events");

const DAY = 24 * 60 * 60 * 1000;
const DEMO_EVENTS = [
  { eventId: "Match-001", name: "Royal Challengers Bengaluru vs Chennai Super Kings", inDays: 14, resaleCapBps: 11000 },
  { eventId: "Match-002", name: "Royal Challengers Bengaluru vs Mumbai Indians", inDays: 21, resaleCapBps: 10000 },
  { eventId: "Match-003", name: "Royal Challengers Bengaluru vs Kolkata Knight Riders", inDays: 28, resaleCapBps: 12500 },
];

async function main() {
  const config = loadConfig();
  await connectDB(config.mongoUri);
  const events = createEventService({ chain: createChainService(config.chain) });

  for (const demo of DEMO_EVENTS) {
    try {
      await events.createEvent({
        eventId: demo.eventId,
        name: demo.name,
        date: new Date(Date.now() + demo.inDays * DAY),
        resaleCapBps: demo.resaleCapBps,
        resaleOpen: true,
        maxPerWallet: 4,
      });
      logger.info({ eventId: demo.eventId }, "event created");
    } catch (error) {
      if (error.code === "EVENT_EXISTS") logger.info({ eventId: demo.eventId }, "event already exists");
      else throw error;
    }
  }
  await disconnectDB();
}

main().catch(async (error) => {
  logger.fatal({ err: error }, "seed failed");
  await disconnectDB().catch(() => {});
  process.exit(1);
});
