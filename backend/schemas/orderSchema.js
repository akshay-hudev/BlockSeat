const { z } = require("zod");
const { eventId } = require("./eventSchema");

// Only the event and seat ids are accepted. Prices and token ids are decided by the server.
const createOrderSchema = z.object({
  eventId,
  seatIds: z
    .array(z.string().regex(/^[A-Z]\d{1,2}-\d{1,3}$/, "Invalid seat id"))
    .min(1, "Pick at least one seat")
    .max(10),
});

const razorpayOrderIdParamSchema = z.object({ orderId: z.string().regex(/^order_\w{6,40}$/, "Invalid order id") });

const checkoutResultSchema = z.object({
  razorpay_order_id: z.string().regex(/^order_\w{6,40}$/),
  razorpay_payment_id: z.string().regex(/^pay_\w{6,40}$/),
  razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/, "Invalid signature"),
});

module.exports = { createOrderSchema, razorpayOrderIdParamSchema, checkoutResultSchema };
