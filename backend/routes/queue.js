// Waiting room routes issue and refresh queue passes before checkout.
const express = require("express");
const rateLimit = require("express-rate-limit");
const errors = require("../lib/errors");
const {
  joinCheckoutQueue,
  getCheckoutQueueStatus,
  allowQueueStatusPoll,
  STATUS_MIN_POLL_MS,
  isWaitingRoomUnavailable,
} = require("../config/waitingRoom");

module.exports = ({ auth }) => {
  const router = express.Router();

  const queueJoinLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: Number(process.env.QUEUE_JOIN_RATE_LIMIT || 30),
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res, next) => next(errors.tooManyRequests("Too many queue join attempts, please retry shortly")),
  });

  const queueStatusLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: Number(process.env.QUEUE_STATUS_RATE_LIMIT || 120),
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res, next) => next(errors.tooManyRequests("Too many queue status checks, please retry shortly")),
  });

  router.post("/join", auth.requireAuth, queueJoinLimiter, async (req, res) => {
    try {
      const result = await joinCheckoutQueue(req.user.bstId);
      return res.json(result);
    } catch (error) {
      if (isWaitingRoomUnavailable(error)) {
        throw errors.unavailable("Waiting room temporarily unavailable");
      }
      throw error;
    }
  });

  router.get("/status/:queueId", auth.requireAuth, queueStatusLimiter, async (req, res) => {
    try {
      const pollAllowed = await allowQueueStatusPoll(req.params.queueId, req.user.bstId);
      if (!pollAllowed) {
        throw errors.tooManyRequests("Queue status polled too quickly", { retryAfterMs: STATUS_MIN_POLL_MS });
      }

      const result = await getCheckoutQueueStatus(req.params.queueId, req.user.bstId);
      if (result.expired) {
        throw new errors.AppError(410, "QUEUE_ENTRY_EXPIRED", "Queue entry expired");
      }
      return res.json(result);
    } catch (error) {
      if (isWaitingRoomUnavailable(error)) {
        throw errors.unavailable("Waiting room temporarily unavailable");
      }
      throw error;
    }
  });

  return router;
};