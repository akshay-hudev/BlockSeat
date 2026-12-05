// Public, non-secret configuration the frontend needs at runtime.
const express = require("express");

module.exports = ({ config, otp, chain }) => {
  const router = express.Router();
  router.get("/", (req, res) =>
    res.json({
      otpDemoMode: otp.revealsCode,
      otpProvider: otp.providerName,
      captchaEnabled: config.captchaEnabled,
      razorpayKeyId: config.razorpay.keyId,
      chainId: config.chain.chainId,
      contractAddress: config.chain.contractAddress,
      explorerUrl: config.chain.explorerUrl || null,
      operatorAddress: chain.operatorAddress,
      qrTokenTtlSeconds: config.qrTokenTtlSeconds,
    })
  );
  return router;
};
