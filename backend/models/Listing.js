// A resale offer. Open listings can be bought by anyone; private ones name a buyer. The seller's
// EIP-712 authorization is created when the listing is made and submitted on-chain on purchase.
const mongoose = require("mongoose");

const listingSchema = new mongoose.Schema(
  {
    tokenId: { type: Number, required: true },
    eventId: { type: String, required: true },
    seat: { type: String, required: true },
    sellerBstId: { type: String, required: true },
    sellerWalletAddress: { type: String, required: true },
    buyerBstId: { type: String, default: null }, // private offer when set
    pricePaise: { type: Number, required: true, min: 100 },
    status: {
      type: String,
      enum: ["listed", "reserved", "paid", "sold", "cancelled", "failed"],
      default: "listed",
    },
    // True while the listing can still change hands; a partial unique index allows one per ticket.
    active: { type: Boolean, default: true },
    authorization: {
      tokenId: { type: String, required: true },
      buyer: { type: String, required: true },
      price: { type: String, required: true },
      nonce: { type: String, required: true },
      deadline: { type: String, required: true },
      signature: { type: String, required: true },
    },
    reservedBy: { type: String, default: null },
    reservedUntil: { type: Date, default: null },
    razorpayOrderId: { type: String, default: null },
    paymentId: { type: String, default: null },
    txHash: { type: String, default: null },
    refundId: { type: String, default: null },
    failureReason: { type: String, default: null },
  },
  { timestamps: true }
);

listingSchema.index({ tokenId: 1 }, { unique: true, partialFilterExpression: { active: true } });
listingSchema.index({ eventId: 1, status: 1 });
listingSchema.index({ sellerBstId: 1, createdAt: -1 });
listingSchema.index({ buyerBstId: 1, status: 1 });
listingSchema.index({ razorpayOrderId: 1 }, { sparse: true });

module.exports = mongoose.model("Listing", listingSchema);
