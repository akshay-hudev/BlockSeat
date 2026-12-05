// Obviously fake configuration used only by tests.
const testEnv = {
  NODE_ENV: "test",
  CORS_ORIGINS: "http://localhost:3000",
  MONGO_URI: "mongodb://127.0.0.1:27017/unused-in-tests",
  JWT_SECRET: "test-jwt-secret-0123456789abcdefghijkl",
  QR_TOKEN_SECRET: "test-qr-secret-0123456789abcdefghijklm",
  QUEUE_PASS_SECRET: process.env.QUEUE_PASS_SECRET,
  OTP_HMAC_SECRET: "test-otp-secret-0123456789abcdefghijkl",
  WALLET_ENCRYPTION_KEY: "ab".repeat(32),
  OTP_PROVIDER: "console",
  CHAIN_RPC_URL: "http://127.0.0.1:8545",
  CHAIN_ID: "31337",
  CONTRACT_ADDRESS: `0x${"1".repeat(40)}`,
  OPERATOR_PRIVATE_KEY: `0x${"2".repeat(64)}`,
  RAZORPAY_KEY_ID: "rzp_test_fakekey",
  RAZORPAY_KEY_SECRET: "rzp-test-secret-for-tests",
  RAZORPAY_WEBHOOK_SECRET: "rzp-webhook-secret-for-tests",
};

module.exports = { testEnv };
