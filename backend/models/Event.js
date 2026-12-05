// Event metadata and the resale policy mirrored from the contract. Seats live in their own
// collection so a seat hold updates one small document instead of the whole event.
const mongoose = require("mongoose");

const eventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    date: { type: Date, required: true },
    venue: { type: String, required: true },
    totalSeats: { type: Number, required: true },
    resaleCapBps: { type: Number, required: true, min: 10_000, max: 20_000 },
    resaleOpen: { type: Boolean, default: true },
    maxPerWallet: { type: Number, required: true, min: 1, max: 10 },
    organizerBstIds: { type: [String], default: [] },
    chain: {
      status: { type: String, enum: ["pending", "created"], default: "pending" },
      eventKey: { type: String },
      txHash: { type: String },
    },
  },
  { timestamps: true }
);

eventSchema.index({ date: 1 });

module.exports = mongoose.model("Event", eventSchema);
