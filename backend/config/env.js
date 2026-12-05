// Loads and validates configuration once at startup. Secrets have no defaults: a missing or weak
// value stops the process with a list of every problem instead of failing later at request time.
const { z } = require("zod");

const hexPrivateKey = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters");
const secret = z.string().min(32, "must be at least 32 characters");
const csv = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
const booleanString = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(5000),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional(),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    CORS_ORIGINS: csv.refine((list) => list.length > 0, "must list at least one allowed origin"),

    MONGO_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, "must be a mongodb:// or mongodb+srv:// URI"),

    JWT_SECRET: secret,
    QR_TOKEN_SECRET: secret,
    QR_TOKEN_TTL_SECONDS: z.coerce.number().int().min(10).max(120).default(30),
    QUEUE_PASS_SECRET: secret,
    WALLET_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be a 32-byte key as 64 hex characters"),

    OTP_HMAC_SECRET: secret,
    OTP_PROVIDER: z.enum(["console", "demo", "twilio"]),
    TWILIO_ACCOUNT_SID: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    TWILIO_FROM_NUMBER: z.string().optional(),
    BOOTSTRAP_ADMIN_PHONES: csv,

    CHAIN_RPC_URL: z.string().url("must be an http(s) URL"),
    CHAIN_ID: z.coerce.number().int().positive(),
    CONTRACT_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 20-byte address"),
    OPERATOR_PRIVATE_KEY: hexPrivateKey,
    GATE_PRIVATE_KEY: hexPrivateKey.optional(),
    BLOCK_EXPLORER_URL: z.string().url().optional(),

    RAZORPAY_KEY_ID: z.string().regex(/^rzp_(test|live)_\w+$/, "must look like rzp_test_..."),
    RAZORPAY_KEY_SECRET: z.string().min(8, "must be set"),
    RAZORPAY_WEBHOOK_SECRET: z.string().min(8).optional(),

    SEAT_HOLD_MINUTES: z.coerce.number().int().min(2).max(30).default(10),
    RECONCILE_INTERVAL_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
    REDIS_URL: z
      .string()
      .regex(/^rediss?:\/\//, "must be a redis:// or rediss:// URL")
      .optional(),
    CAPTCHA_ENABLED: booleanString,
    TURNSTILE_SECRET_KEY: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: "custom", path: [path], message });

    if (env.NODE_ENV === "production" && env.OTP_PROVIDER === "console") {
      issue(
        "OTP_PROVIDER",
        "the console provider only works outside production; use twilio, or demo for an explicitly labelled demo"
      );
    }
    if (env.OTP_PROVIDER === "twilio") {
      for (const key of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"]) {
        if (!env[key]) issue(key, "is required when OTP_PROVIDER=twilio");
      }
    }
    if (env.CAPTCHA_ENABLED && !env.TURNSTILE_SECRET_KEY) {
      issue("TURNSTILE_SECRET_KEY", "is required when CAPTCHA_ENABLED=true");
    }
    const secrets = ["JWT_SECRET", "QR_TOKEN_SECRET", "QUEUE_PASS_SECRET", "OTP_HMAC_SECRET"];
    const seen = new Map();
    for (const key of secrets) {
      if (seen.has(env[key])) issue(key, `must differ from ${seen.get(env[key])}`);
      seen.set(env[key], key);
    }
  });

class ConfigError extends Error {
  constructor(issues) {
    super(`Invalid configuration:\n${issues.map((line) => `  - ${line}`).join("\n")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function loadConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Report variable names and rules only, never the offending values.
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`));
  }
  const e = result.data;
  return Object.freeze({
    env: e.NODE_ENV,
    isProduction: e.NODE_ENV === "production",
    port: e.PORT,
    logLevel: e.LOG_LEVEL ?? (e.NODE_ENV === "test" ? "silent" : "info"),
    trustProxyHops: e.TRUST_PROXY_HOPS,
    corsOrigins: e.CORS_ORIGINS,
    mongoUri: e.MONGO_URI,
    jwtSecret: e.JWT_SECRET,
    qrTokenSecret: e.QR_TOKEN_SECRET,
    qrTokenTtlSeconds: e.QR_TOKEN_TTL_SECONDS,
    walletEncryptionKey: Buffer.from(e.WALLET_ENCRYPTION_KEY, "hex"),
    otp: {
      hmacSecret: e.OTP_HMAC_SECRET,
      provider: e.OTP_PROVIDER,
      twilio: {
        accountSid: e.TWILIO_ACCOUNT_SID,
        authToken: e.TWILIO_AUTH_TOKEN,
        fromNumber: e.TWILIO_FROM_NUMBER,
      },
    },
    bootstrapAdminPhones: e.BOOTSTRAP_ADMIN_PHONES,
    chain: {
      rpcUrl: e.CHAIN_RPC_URL,
      chainId: e.CHAIN_ID,
      contractAddress: e.CONTRACT_ADDRESS,
      operatorPrivateKey: e.OPERATOR_PRIVATE_KEY,
      gatePrivateKey: e.GATE_PRIVATE_KEY,
      explorerUrl: e.BLOCK_EXPLORER_URL,
    },
    razorpay: {
      keyId: e.RAZORPAY_KEY_ID,
      keySecret: e.RAZORPAY_KEY_SECRET,
      webhookSecret: e.RAZORPAY_WEBHOOK_SECRET,
    },
    seatHoldMinutes: e.SEAT_HOLD_MINUTES,
    reconcileIntervalMs: e.RECONCILE_INTERVAL_SECONDS * 1000,
    captchaEnabled: e.CAPTCHA_ENABLED,
  });
}

module.exports = { loadConfig, ConfigError };
