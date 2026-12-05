// Primary-sale order. The Razorpay order id is the idempotency key: confirming the same order
// twice, or receiving its webhook after the browser confirmed it, never mints twice.
const mongoose = require("mongoose");

const orderSeatSchema = new mongoose.Schema(
  {
    seatId: { type: String, required: true },
    pricePaise: { type: Number, required: true },
    resellable: { type: Boolean, required: true },
    tokenId: { type: Number, default: null },
    txHash: { type: String, default: null },
    status: { type: String, enum: ["pending", "minted", "refunded"], default: "pending" },
    failureReason: { type: String, default: null },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    orderRef: { type: String, required: true, unique: true },
    razorpayOrderId: { type: String, required: true, unique: true },
    buyerBstId: { type: String, required: true },
    buyerWalletAddress: { type: String, required: true },
    eventId: { type: String, required: true },
    seats: { type: [orderSeatSchema], required: true },
    amountPaise: { type: Number, required: true },
    status: {
      type: String,
      enum: ["created", "paid", "fulfilling", "fulfilled", "refunded", "failed"],
      default: "created",
    },
    paymentId: { type: String, default: null },
    refund: {
      id: { type: String, default: null },
      amountPaise: { type: Number, default: 0 },
    },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    holdExpiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

orderSchema.index({ buyerBstId: 1, createdAt: -1 });
orderSchema.index({ paymentId: 1 }, { unique: true, partialFilterExpression: { paymentId: { $type: "string" } } });

module.exports = mongoose.model("Order", orderSchema);
