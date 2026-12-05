// Background reconciliation, so a captured payment always ends in a ticket or a refund even when
// no Razorpay webhook is configured. The checkout callback (/orders/:id/confirm) is the primary
// path; this covers the two ways it can fall short:
//   1. The buyer paid but the browser never called /confirm (tab closed, network drop).
//      The reconciler asks Razorpay for a captured payment on recent unconfirmed orders.
//   2. /confirm recorded the payment but the chain was unavailable, leaving the order "failed".
//      The reconciler retries fulfilment (minting is idempotent per order and token id).
// The same applies to resale listings. Every step reuses the idempotent services the routes use.
const Order = require("../models/Order");
const Listing = require("../models/Listing");

const MINUTE = 60 * 1000;
// Give the browser time to confirm first; the services are idempotent, but this avoids racing it.
const GRACE_MS = 2 * MINUTE;
// Stop asking Razorpay about an abandoned checkout this long after its seat hold expired.
const POLL_AFTER_HOLD_MS = 15 * MINUTE;
const RETRY_WINDOW_MS = 24 * 60 * MINUTE;
const BATCH = 20;

function createReconciler({ orders, resale, payments, logger, intervalMs = MINUTE }) {
  let timer = null;
  let running = false;

  const attempt = async (label, id, fn) => {
    try {
      await fn();
    } catch (error) {
      logger.warn({ err: error, [label]: String(id) }, "reconciliation step failed; will retry");
    }
  };

  async function runOnce(now = new Date()) {
    if (running) return;
    running = true;
    try {
      const graceCutoff = new Date(now - GRACE_MS);

      const unconfirmed = await Order.find({
        status: "created",
        paymentId: null,
        createdAt: { $lte: graceCutoff },
        holdExpiresAt: { $gte: new Date(now - POLL_AFTER_HOLD_MS) },
      })
        .limit(BATCH)
        .lean();
      for (const order of unconfirmed) {
        await attempt("orderRef", order.orderRef, async () => {
          const paymentId = await payments.findCapturedPayment(order.razorpayOrderId);
          if (paymentId) await orders.handleCapturedPayment({ razorpayOrderId: order.razorpayOrderId, paymentId });
        });
      }

      const unfulfilled = await Order.find({
        paymentId: { $ne: null },
        updatedAt: { $gte: new Date(now - RETRY_WINDOW_MS) },
        $or: [{ status: { $in: ["paid", "failed"] } }, { status: "fulfilling", lockedUntil: { $lte: now } }],
      })
        .limit(BATCH)
        .lean();
      for (const order of unfulfilled) {
        await attempt("orderRef", order.orderRef, () => orders.fulfil(order._id));
      }

      const unsettled = await Listing.find({
        updatedAt: { $lte: graceCutoff, $gte: new Date(now - RETRY_WINDOW_MS) },
        razorpayOrderId: { $ne: null },
        $or: [{ status: "paid" }, { status: "reserved", paymentId: null, reservedUntil: { $gte: new Date(now - POLL_AFTER_HOLD_MS) } }],
      })
        .limit(BATCH)
        .lean();
      for (const listing of unsettled) {
        await attempt("listingId", listing._id, async () => {
          const paymentId = listing.paymentId || (await payments.findCapturedPayment(listing.razorpayOrderId));
          if (paymentId) await resale.settle({ listingId: listing._id, razorpayOrderId: listing.razorpayOrderId, paymentId });
        });
      }
    } finally {
      running = false;
    }
  }

  return {
    runOnce,
    start() {
      if (timer || intervalMs <= 0) return;
      timer = setInterval(() => runOnce().catch((error) => logger.error({ err: error }, "reconciliation failed")), intervalMs);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}

module.exports = { createReconciler, GRACE_MS };
