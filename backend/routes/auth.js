// Phone login: request a one-time code, then exchange it for a session token. A first login
// creates the account and its custodial wallet.
const express = require("express");
const User = require("../models/User");
const validate = require("../middleware/validate");
const errors = require("../lib/errors");
const { nextSequence } = require("../lib/sequence");
const { verifyCaptcha } = require("../config/captcha");
const { requestOtpSchema, verifyOtpSchema } = require("../schemas/authSchema");

module.exports = ({ config, auth, otp, wallets, limiters }) => {
  const router = express.Router();

  router.post(
    "/otp/request",
    limiters.otpRequestPerIp,
    validate(requestOtpSchema),
    limiters.otpRequest,
    async (req, res) => {
      const { phone, captchaToken } = req.valid.body;
      if (config.captchaEnabled) {
        const captcha = await verifyCaptcha({ token: captchaToken, remoteIp: req.ip });
        if (!captcha.ok) throw errors.badRequest("CAPTCHA verification failed", undefined, "CAPTCHA_FAILED");
      }
      const staff =
        config.bootstrapAdminPhones.includes(phone) || Boolean(await User.exists({ phone, "roles.0": { $exists: true } }));
      const result = await otp.request(phone, { staff });
      res.status(202).json({ message: "Code sent", phoneHint: `+91 ******${phone.slice(-4)}`, ...result });
    }
  );

  router.post("/otp/verify", validate(verifyOtpSchema), limiters.otpVerify, async (req, res) => {
    const { phone, code } = req.valid.body;
    await otp.verify(phone, code);

    let user = await User.findOne({ phone });
    let isNewUser = false;
    if (!user) {
      const wallet = wallets.createWallet();
      const seq = await nextSequence("bstId");
      user = await User.create({
        phone,
        bstId: `BST-${new Date().getFullYear()}-${String(seq).padStart(5, "0")}`,
        walletAddress: wallet.address,
        encryptedPrivateKey: wallet.encryptedPrivateKey,
      });
      isNewUser = true;
    }
    if (config.bootstrapAdminPhones.includes(phone) && !user.roles.includes("admin")) {
      user.roles.push("admin");
      await user.save();
    }
    req.log.info({ bstId: user.bstId, isNewUser }, "user signed in");

    res.json({
      token: auth.issueToken(user),
      user: { bstId: user.bstId, walletAddress: user.walletAddress, roles: user.roles },
      isNewUser,
    });
  });

  router.get("/me", auth.requireAuth, (req, res) => res.json({ user: req.user }));

  return router;
};
