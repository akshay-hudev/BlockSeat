// Off-chain mirror of a minted ticket. The chain is the source of truth for ownership and use;
// this record adds the owner's BST id and the QR version. No secret is stored or returned.
const mongoose = require("mongoose");

const ticketSchema = new mongoose.Schema(
  {
    tokenId: { type: Number, required: true, unique: true },
    eventId: { type: String, required: true },
    seat: { type: String, required: true },
    ownerBstId: { type: String, required: true },
    ownerWalletAddress: { type: String, required: true },
    faceValuePaise: { type: Number, required: true },
    resellable: { type: Boolean, required: true },
    orderRef: { type: String, required: true },
    mintTxHash: { type: String, required: true },
    transferCount: { type: Number, default: 0 },
    // Bumped on every ownership change so QR codes issued to a previous owner stop working.
    qrVersion: { type: Number, default: 1 },
    isUsed: { type: Boolean, default: false },
    admission: {
      state: { type: String, enum: ["none", "pending", "done"], default: "none" },
      startedAt: { type: Date, default: null },
      admittedAt: { type: Date, default: null },
      admittedBy: { type: String, default: null },
      txHash: { type: String, default: null },
    },
  },
  { timestamps: true }
);

ticketSchema.index({ eventId: 1, seat: 1 }, { unique: true });
ticketSchema.index({ ownerBstId: 1, eventId: 1 });

module.exports = mongoose.model("Ticket", ticketSchema);
