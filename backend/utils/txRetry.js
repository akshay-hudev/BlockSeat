// Sends a transaction with bounded retries, without ever applying an operation twice.
//
// Before every attempt the caller-supplied `isAlreadyApplied` reads on-chain state (token issued,
// payment reference used, ticket burned). If an earlier attempt landed after we gave up on it,
// the operation is reported as done instead of being sent again. The contract also rejects
// duplicates, so even a lost race cannot double-mint or double-transfer; it can only waste gas.
const { logger } = require("../config/logger");

const RETRYABLE_CODES = new Set(["NETWORK_ERROR", "SERVER_ERROR", "TIMEOUT", "NONCE_EXPIRED", "REPLACEMENT_UNDERPRICED"]);

const isRetryable = (error) =>
  RETRYABLE_CODES.has(error?.code) || /nonce too low|replacement transaction underpriced/i.test(error?.message || "");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendWithRetry(send, { isAlreadyApplied, retries = 3, baseDelayMs = 1000, label = "tx" } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    if (isAlreadyApplied && (await isAlreadyApplied())) {
      logger.info({ label, attempt }, "chain operation already applied; not sending");
      return { alreadyApplied: true, txHash: null };
    }
    try {
      const tx = await send();
      const receipt = await tx.wait();
      return { alreadyApplied: false, txHash: receipt?.hash ?? tx.hash };
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === retries) {
        logger.error({ label, attempt, code: error.code, revert: error.revert?.name }, "chain operation failed");
        throw error;
      }
      const delay = baseDelayMs * 2 ** (attempt - 1);
      logger.warn({ label, attempt, code: error.code, delay }, "chain operation failed; retrying");
      await sleep(delay);
    }
  }
  throw lastError;
}

module.exports = { sendWithRetry, isRetryable };
