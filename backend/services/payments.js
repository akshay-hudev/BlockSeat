// Razorpay (test mode) integration. Every amount is decided by the server; the browser only
// relays Razorpay's signed result back, and the server checks it before anything is minted or moved.
const crypto = require("crypto");
const Razorpay = require("razorpay");

const hmacHex = (secret, payload) => crypto.createHmac("sha256", secret).update(payload).digest("hex");

const safeEqualHex = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
};

function createPaymentService({ keyId, keySecret, webhookSecret }, client = new Razorpay({ key_id: keyId, key_secret: keySecret })) {
  return {
    keyId,
    webhooksEnabled: Boolean(webhookSecret),

    createOrder({ amountPaise, receipt, notes }) {
      return client.orders.create({ amount: amountPaise, currency: "INR", receipt, notes });
    },

    /** Razorpay Checkout signs `order_id|payment_id` with the key secret on success. */
    verifyCheckoutSignature({ orderId, paymentId, signature }) {
      return safeEqualHex(hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
    },

    verifyWebhookSignature(rawBody, signature) {
      if (!webhookSecret) return false;
      return safeEqualHex(hmacHex(webhookSecret, rawBody), signature);
    },

    /**
     * Confirms with Razorpay's API that the payment belongs to the order, is for the expected
     * amount, and is captured (capturing it if the account does not auto-capture).
     */
    async assertCaptured({ paymentId, orderId, amountPaise }) {
      const payment = await client.payments.fetch(paymentId);
      if (payment.order_id !== orderId || Number(payment.amount) !== amountPaise || payment.currency !== "INR") {
        return { ok: false, reason: "payment does not match the order" };
      }
      if (payment.status === "authorized") {
        await client.payments.capture(paymentId, amountPaise, "INR");
        return { ok: true };
      }
      return payment.status === "captured" ? { ok: true } : { ok: false, reason: `payment is ${payment.status}` };
    },

    /** Id of a captured (or authorized) payment on the order, if the buyer paid; otherwise null. */
    async findCapturedPayment(orderId) {
      const { items = [] } = await client.orders.fetchPayments(orderId);
      const paid = items.find((payment) => payment.status === "captured" || payment.status === "authorized");
      return paid ? paid.id : null;
    },

    async refund({ paymentId, amountPaise, notes }) {
      const refund = await client.payments.refund(paymentId, { amount: amountPaise, notes });
      return { id: refund.id, amountPaise };
    },
  };
}

module.exports = { createPaymentService, hmacHex };
