// Protects checkout creation with a short-lived, single-use waiting-room pass.
const jwt = require("jsonwebtoken");
const { QUEUE_SCOPE, QUEUE_PASS_SECRET, claimCheckoutQueuePass, isWaitingRoomUnavailable } = require("../config/waitingRoom");
const errors = require("../lib/errors");

const waitingRoomRequired = (message) =>
  errors.forbidden(message, { waitingRoomRequired: true, joinUrl: "/queue/join" }, "WAITING_ROOM_REQUIRED");

module.exports = async (req, res, next) => {
  const rawPass = req.get("x-blockseat-queue-pass");
  if (!rawPass) throw waitingRoomRequired("Join the waiting room before checkout");

  let decoded;
  try {
    decoded = jwt.verify(rawPass, QUEUE_PASS_SECRET, { algorithms: ["HS256"] });
  } catch {
    throw waitingRoomRequired("Invalid queue pass");
  }
  if (decoded.scope !== QUEUE_SCOPE) throw waitingRoomRequired("Invalid queue pass scope");
  if (!req.user || decoded.bstId !== req.user.bstId) throw waitingRoomRequired("Queue pass does not belong to this user");

  let claimed;
  try {
    claimed = await claimCheckoutQueuePass(decoded.queueId, req.user.bstId);
  } catch (error) {
    if (isWaitingRoomUnavailable(error)) throw errors.unavailable("Waiting room temporarily unavailable");
    throw error;
  }
  if (!claimed) throw waitingRoomRequired("Queue pass expired or already used");

  req.queuePass = decoded;
  return next();
};
