// MongoDB connection. Index builds run at startup (autoIndex) so the unique constraints the
// application relies on (seat per event, token id, one active listing per ticket) always exist.
const mongoose = require("mongoose");
const { logger } = require("./logger");

mongoose.set("strictQuery", true);

async function connectDB(uri) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  await mongoose.connection.syncIndexes();
  logger.info("MongoDB connected");
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = { connectDB, disconnectDB };
