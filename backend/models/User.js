// A user is identified by phone (verified by OTP) and owns one custodial wallet.
const mongoose = require("mongoose");

const ROLES = ["admin", "organizer", "gate"];

const userSchema = new mongoose.Schema(
  {
    phone: { type: String, required: true, unique: true },
    bstId: { type: String, required: true, unique: true },
    walletAddress: { type: String, required: true, unique: true },
    // AES-256-GCM ciphertext; see services/wallets.js. Never returned by any route.
    encryptedPrivateKey: { type: String, required: true, select: false },
    roles: { type: [{ type: String, enum: ROLES }], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("User", userSchema);
module.exports.ROLES = ROLES;
