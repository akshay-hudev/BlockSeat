// Primary-sale checkout.
const express = require("express");
const Order = require("../models/Order");
const errors = require("../lib/errors");
const validate = require("../middleware/validate");
const requireQueuePass = require("../middleware/queuePass");
const { createOrderSchema, razorpayOrderIdParamSchema, checkoutResultSchema } = require("../schemas/orderSchema");

const publicOrder = (order) => ({
  orderId: order.razorpayOrderId,
  eventId: order.eventId,
  status: order.status,
  amountPaise: order.amountPaise,
  holdExpiresAt: order.holdExpiresAt,
  seats: order.seats.map((seat) => ({
    seatId: seat.seatId,
    pricePaise: seat.pricePaise,
    resellable: seat.resellable,
    status: seat.status,
    tokenId: seat.tokenId,
    txHash: seat.txHash,
    failureReason: seat.failureReason,
  })),
  refundedPaise: order.refund?.amountPaise || 0,
});

module.exports = ({ auth, orders, payments, limiters }) => {
  const router = express.Router();

  router.post("/", auth.requireAuth, limiters.checkout, requireQueuePass, validate(createOrderSchema), async (req, res) => {
    const order = await orders.createOrder({ user: req.user, ...req.valid.body });
    res.status(201).json({ order: publicOrder(order), razorpayKeyId: payments.keyId, currency: "INR" });
  });

  router.post(
    "/:orderId/confirm",
    auth.requireAuth,
    limiters.checkout,
    validate(razorpayOrderIdParamSchema, "params"),
    validate(checkoutResultSchema),
    async (req, res) => {
      const body = req.valid.body;
      if (body.razorpay_order_id !== req.valid.params.orderId) {
        throw errors.badRequest("Order id mismatch", undefined, "PAYMENT_INVALID");
      }
      const order = await orders.confirm({
        user: req.user,
        razorpayOrderId: body.razorpay_order_id,
        paymentId: body.razorpay_payment_id,
        signature: body.razorpay_signature,
      });
      res.json({ order: publicOrder(order) });
    }
  );

  router.get("/:orderId", auth.requireAuth, validate(razorpayOrderIdParamSchema, "params"), async (req, res) => {
    const order = await Order.findOne({ razorpayOrderId: req.valid.params.orderId, buyerBstId: req.user.bstId }).lean();
    if (!order) throw errors.notFound("Order not found");
    res.json({ order: publicOrder(order) });
  });

  return router;
};
