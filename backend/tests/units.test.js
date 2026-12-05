const crypto = require("crypto");
const { loadConfig, ConfigError } = require("../config/env");
const { sendWithRetry } = require("../utils/txRetry");
const { createWalletService } = require("../services/wallets");
const { twilioProvider } = require("../services/otp/providers");
const { testEnv } = require("./helpers/testEnv");

describe("config", () => {
  it("loads a complete configuration", () => {
    const config = loadConfig(testEnv);
    expect(config.walletEncryptionKey).toHaveLength(32);
    expect(config.corsOrigins).toEqual(["http://localhost:3000"]);
  });

  it("refuses to start without secrets and lists every problem without echoing values", () => {
    const { JWT_SECRET, QR_TOKEN_SECRET, ...rest } = testEnv;
    try {
      loadConfig({ ...rest, OPERATOR_PRIVATE_KEY: "0x1234" });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const text = error.issues.join("\n");
      expect(text).toMatch(/JWT_SECRET/);
      expect(text).toMatch(/QR_TOKEN_SECRET/);
      expect(text).toMatch(/OPERATOR_PRIVATE_KEY/);
      expect(text).not.toContain("0x1234");
    }
  });

  it("rejects weak or shared secrets", () => {
    expect(() => loadConfig({ ...testEnv, JWT_SECRET: "short" })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...testEnv, QR_TOKEN_SECRET: testEnv.JWT_SECRET })).toThrow(/must differ/);
  });

  it("does not allow the console OTP provider in production", () => {
    expect(() => loadConfig({ ...testEnv, NODE_ENV: "production" })).toThrow(/console provider/);
    expect(() => loadConfig({ ...testEnv, NODE_ENV: "production", OTP_PROVIDER: "demo" })).not.toThrow();
  });

  it("requires Twilio credentials for the Twilio provider", () => {
    expect(() => loadConfig({ ...testEnv, OTP_PROVIDER: "twilio" })).toThrow(/TWILIO_ACCOUNT_SID/);
  });
});

describe("sendWithRetry", () => {
  const tx = (hash) => ({ hash, wait: async () => ({ hash }) });

  it("retries transient failures with backoff", async () => {
    let calls = 0;
    const result = await sendWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error("timeout"), { code: "TIMEOUT" });
        return tx("0xabc");
      },
      { baseDelayMs: 1 }
    );
    expect(result).toEqual({ alreadyApplied: false, txHash: "0xabc" });
    expect(calls).toBe(3);
  });

  it("does not retry a revert", async () => {
    let calls = 0;
    await expect(
      sendWithRetry(
        async () => {
          calls += 1;
          throw Object.assign(new Error("reverted"), { code: "CALL_EXCEPTION" });
        },
        { baseDelayMs: 1 }
      )
    ).rejects.toThrow("reverted");
    expect(calls).toBe(1);
  });

  it("does not resend once an earlier attempt has landed", async () => {
    let landed = false;
    let sends = 0;
    const result = await sendWithRetry(
      async () => {
        sends += 1;
        landed = true; // the transaction was mined, but the client saw a timeout
        throw Object.assign(new Error("timeout"), { code: "TIMEOUT" });
      },
      { baseDelayMs: 1, isAlreadyApplied: async () => landed }
    );
    expect(result).toEqual({ alreadyApplied: true, txHash: null });
    expect(sends).toBe(1);
  });
});

describe("custodial wallets", () => {
  const wallets = createWalletService({ encryptionKey: crypto.randomBytes(32) });

  it("encrypts keys with AES-GCM and detects tampering", () => {
    const encrypted = wallets.encrypt("0xsecret");
    expect(encrypted).not.toContain("secret");
    expect(wallets.decrypt(encrypted)).toBe("0xsecret");
    const parts = encrypted.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => wallets.decrypt(parts.join(":"))).toThrow();
  });

  it("uses a fresh IV for every encryption", () => {
    expect(wallets.encrypt("same")).not.toBe(wallets.encrypt("same"));
  });

  it("rejects a key of the wrong size", () => {
    expect(() => createWalletService({ encryptionKey: Buffer.alloc(16) })).toThrow();
  });
});

describe("Twilio OTP provider", () => {
  it("posts the code to Twilio's Messages API with basic auth", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 201 };
    };
    const provider = twilioProvider({ accountSid: "AC123", authToken: "token", fromNumber: "+15005550006" }, fetchImpl);
    await provider.send("9876543210", "123456");
    expect(calls[0].url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    expect(calls[0].init.headers.Authorization).toBe(`Basic ${Buffer.from("AC123:token").toString("base64")}`);
    const body = new URLSearchParams(calls[0].init.body);
    expect(body.get("To")).toBe("+919876543210");
    expect(body.get("Body")).toContain("123456");
  });

  it("throws when Twilio rejects the message", async () => {
    const provider = twilioProvider({ accountSid: "AC1", authToken: "t", fromNumber: "+1" }, async () => ({ ok: false, status: 401 }));
    await expect(provider.send("9876543210", "123456")).rejects.toThrow(/401/);
  });
});
