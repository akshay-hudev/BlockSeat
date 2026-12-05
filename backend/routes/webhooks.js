// Razorpay webhooks complete purchases even if the buyer closes the browser before the app
// confirms. The raw body is HMAC-verified; processing is idempotent, so redeliveries are harmless.
const express = require("express");
const errors = require("../lib/errors");

module.exports = ({ payments, orders, resale, logger }) => {
  const router = express.Router();

  async function process(event) {
    if (event.event !== "payment.captured") return;
    const payment = event.payload?.payment?.entity;
    if (!payment?.order_id || !payment?.id) return;
    const args = { razorpayOrderId: payment.order_id, paymentId: payment.id };
    const handled = (await orders.handleCapturedPayment(args)) || (await resale.handleCapturedPayment(args));
    if (!handled) logger.warn(args, "webhook for an unknown order");
  }

  router.post("/razorpay", express.raw({ type: "application/json", limit: "256kb" }), (req, res) => {
    if (!payments.webhooksEnabled) throw errors.notFound("Webhooks are not configured");
    const signature = req.get("x-razorpay-signature") || "";
    if (!Buffer.isBuffer(req.body) || !payments.verifyWebhookSignature(req.body, signature)) {
      throw errors.unauthenticated("Invalid webhook signature", undefined, "WEBHOOK_SIGNATURE_INVALID");
    }
    let event;
    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch {
      throw errors.badRequest("Invalid JSON", undefined, "INVALID_JSON");
    }
    // Acknowledge first: minting can take longer than Razorpay's webhook timeout.
    res.status(200).json({ received: true });
    process(event).catch((error) => logger.error({ err: error }, "webhook processing failed"));
  });

  router.process = process;
  return router;
};
