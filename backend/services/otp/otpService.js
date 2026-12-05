// Phone OTP challenges: random 6-digit codes, stored only as an HMAC, valid for 5 minutes,
// at most 5 guesses per code, a 30 s resend cooldown and 5 codes per phone per hour.
//
// In demo mode the code is returned to the browser, which proves nothing about phone ownership.
// That is acceptable for customer accounts on a test deployment, but not for staff: otherwise
// anyone who learns an admin's or gate operator's number could sign in as them. Staff codes are
// therefore never revealed; they are written to the server log, which only the operator can read.
const crypto = require("crypto");
const OtpChallenge = require("../../models/OtpChallenge");
const errors = require("../../lib/errors");
const { logger } = require("../../config/logger");
const { maskPhone } = require("./providers");

const CODE_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const SEND_WINDOW_MS = 60 * 60 * 1000;
const MAX_SENDS_PER_WINDOW = 5;
const MAX_ATTEMPTS = 5;

function createOtpService({ hmacSecret, provider, now = () => Date.now() }) {
  const hashCode = (phone, code) => crypto.createHmac("sha256", hmacSecret).update(`${phone}:${code}`).digest("hex");
  const matches = (expectedHex, phone, code) => {
    const actual = Buffer.from(hashCode(phone, code), "hex");
    const expected = Buffer.from(expectedHex, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };

  /** @param {{ staff?: boolean }} options staff: the phone belongs to an admin or gate account. */
  async function request(phone, { staff = false } = {}) {
    const current = now();
    const existing = await OtpChallenge.findOne({ phone }).lean();

    if (existing && current - existing.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((RESEND_COOLDOWN_MS - (current - existing.lastSentAt.getTime())) / 1000);
      throw errors.tooManyRequests("Please wait before requesting another code", { retryAfterSeconds }, "OTP_COOLDOWN");
    }

    const windowOpen = existing && current - existing.windowStartedAt.getTime() < SEND_WINDOW_MS;
    const windowStartedAt = windowOpen ? existing.windowStartedAt : new Date(current);
    const sendCount = (windowOpen ? existing.sendCount : 0) + 1;
    if (sendCount > MAX_SENDS_PER_WINDOW) {
      const retryAfterSeconds = Math.ceil((windowStartedAt.getTime() + SEND_WINDOW_MS - current) / 1000);
      throw errors.tooManyRequests("Too many codes requested for this number", { retryAfterSeconds }, "OTP_SEND_LIMIT");
    }

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = new Date(current + CODE_TTL_MS);
    const update = {
      phone,
      codeHash: hashCode(phone, code),
      expiresAt,
      attempts: 0,
      sendCount,
      windowStartedAt,
      lastSentAt: new Date(current),
      purgeAt: new Date(Math.max(expiresAt.getTime(), windowStartedAt.getTime() + SEND_WINDOW_MS)),
    };

    // Optimistic concurrency: only replace the challenge we read, so two parallel requests cannot
    // both pass the cooldown check. A lost race surfaces as a cooldown error.
    try {
      const filter = existing ? { phone, lastSentAt: existing.lastSentAt } : { phone };
      const result = await OtpChallenge.updateOne(filter, { $set: update }, { upsert: !existing });
      if (existing && result.matchedCount === 0) throw Object.assign(new Error("race"), { code: 11000 });
    } catch (error) {
      if (error.code === 11000) {
        throw errors.tooManyRequests("Please wait before requesting another code", { retryAfterSeconds: 30 }, "OTP_COOLDOWN");
      }
      throw error;
    }

    const reveal = provider.revealsCode && !staff;
    try {
      if (provider.revealsCode && staff) {
        logger.warn({ phone: maskPhone(phone), staffLoginCode: code }, "demo mode: staff login code written to the server log only");
      } else {
        await provider.send(phone, code);
      }
    } catch (error) {
      logger.error({ err: error, provider: provider.name }, "OTP delivery failed");
      await OtpChallenge.updateOne({ phone }, { $set: { codeHash: null } });
      throw errors.badGateway("Could not send the code. Please try again.", undefined, "OTP_DELIVERY_FAILED");
    }

    return {
      expiresInSeconds: CODE_TTL_MS / 1000,
      resendAfterSeconds: RESEND_COOLDOWN_MS / 1000,
      ...(reveal ? { demoCode: code } : {}),
    };
  }

  async function verify(phone, code) {
    const challenge = await OtpChallenge.findOne({ phone }).lean();
    if (!challenge || !challenge.codeHash) {
      throw errors.badRequest("No active code for this number. Request a new one.", undefined, "OTP_INVALID");
    }
    if (challenge.expiresAt.getTime() <= now()) {
      throw errors.badRequest("This code has expired. Request a new one.", undefined, "OTP_EXPIRED");
    }

    // Count the attempt before comparing, atomically, so parallel guesses cannot exceed the limit.
    const counted = await OtpChallenge.findOneAndUpdate(
      { _id: challenge._id, codeHash: challenge.codeHash, attempts: { $lt: MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true }
    ).lean();
    if (!counted) {
      throw errors.tooManyRequests("Too many incorrect attempts. Request a new code.", undefined, "OTP_LOCKED");
    }

    if (!matches(counted.codeHash, phone, code)) {
      const attemptsRemaining = MAX_ATTEMPTS - counted.attempts;
      throw errors.badRequest("Incorrect code", { attemptsRemaining }, "OTP_INVALID");
    }

    // Single use: consume the exact code we verified.
    const consumed = await OtpChallenge.updateOne(
      { _id: counted._id, codeHash: counted.codeHash },
      { $set: { codeHash: null } }
    );
    if (consumed.modifiedCount !== 1) {
      throw errors.badRequest("This code was already used. Request a new one.", undefined, "OTP_INVALID");
    }
  }

  return { request, verify, providerName: provider.name, revealsCode: provider.revealsCode };
}

module.exports = { createOtpService, MAX_ATTEMPTS, MAX_SENDS_PER_WINDOW, RESEND_COOLDOWN_MS, CODE_TTL_MS };
