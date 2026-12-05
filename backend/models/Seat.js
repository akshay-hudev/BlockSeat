// A seat is available, held by an unpaid order (until holdExpiresAt) or sold.
const mongoose = require("mongoose");

const seatSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true },
    seatId: { type: String, required: true },
    row: { type: String, required: true },
    section: { type: String, required: true },
    category: { type: String, required: true },
    price: { type: Number, required: true, min: 1 }, // whole rupees
    resellable: { type: Boolean, default: true },
    status: { type: String, enum: ["available", "held", "sold"], default: "available" },
    orderRef: { type: String, default: null },
    holdExpiresAt: { type: Date, default: null },
  },
  { versionKey: false }
);

seatSchema.index({ eventId: 1, seatId: 1 }, { unique: true });
seatSchema.index({ eventId: 1, status: 1 });

module.exports = mongoose.model("Seat", seatSchema);
