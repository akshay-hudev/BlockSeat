// One OTP challenge per phone. Only an HMAC of the code is stored. The document also tracks the
// per-phone send window, so it is purged by TTL only after both the code and the window expire.
const mongoose = require("mongoose");

const otpChallengeSchema = new mongoose.Schema(
  {
    phone: { type: String, required: true, unique: true },
    codeHash: { type: String, default: null },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    sendCount: { type: Number, default: 0 },
    windowStartedAt: { type: Date, required: true },
    lastSentAt: { type: Date, required: true },
    purgeAt: { type: Date, required: true },
  },
  { versionKey: false }
);

otpChallengeSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("OtpChallenge", otpChallengeSchema);
