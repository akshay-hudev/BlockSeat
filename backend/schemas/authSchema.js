const { z } = require("zod");

const phone = z.string().regex(/^[6-9]\d{9}$/, "Must be a valid 10-digit Indian mobile number");

const requestOtpSchema = z.object({
  phone,
  captchaToken: z.string().min(1).max(2048).optional(),
});

const verifyOtpSchema = z.object({
  phone,
  code: z.string().regex(/^\d{6}$/, "Must be exactly 6 digits"),
});

module.exports = { requestOtpSchema, verifyOtpSchema };
