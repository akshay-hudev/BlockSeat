const OtpChallenge = require("../models/OtpChallenge");
const User = require("../models/User");
const { startDatabase, stopDatabase, clearDatabase, buildHarness } = require("./helpers/harness");
const { MAX_ATTEMPTS } = require("../services/otp/otpService");

let h;
beforeAll(startDatabase);
afterAll(stopDatabase);
beforeEach(async () => {
  await clearDatabase();
  h = buildHarness();
});

const PHONE = "9876543210";

describe("OTP login", () => {
  it("sends a random 6-digit code, stores only its HMAC and never returns it", async () => {
    const res = await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    expect(res.body.demoCode).toBeUndefined();
    const code = h.lastCodeFor(PHONE);
    expect(code).toMatch(/^\d{6}$/);

    const challenge = await OtpChallenge.findOne({ phone: PHONE }).lean();
    expect(challenge.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(challenge)).not.toContain(code);
  });

  it("rejects the old hard-coded code 111111", async () => {
    await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    if (h.lastCodeFor(PHONE) === "111111") return; // 1 in a million: the random code happened to match
    const res = await h.api.post("/auth/otp/verify").send({ phone: PHONE, code: "111111" }).expect(400);
    expect(res.body.error.code).toBe("OTP_INVALID");
  });

  it("creates the account and custodial wallet on first login and returns a session", async () => {
    await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    const res = await h.api.post("/auth/otp/verify").send({ phone: PHONE, code: h.lastCodeFor(PHONE) }).expect(200);
    expect(res.body.isNewUser).toBe(true);
    expect(res.body.user.bstId).toMatch(/^BST-\d{4}-00001$/);
    expect(res.body.user.walletAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(res.body.user).not.toHaveProperty("encryptedPrivateKey");

    const me = await h.api.get("/auth/me").set("Authorization", `Bearer ${res.body.token}`).expect(200);
    expect(me.body.user.bstId).toBe(res.body.user.bstId);

    const stored = await User.findOne({ phone: PHONE }).select("+encryptedPrivateKey").lean();
    expect(stored.encryptedPrivateKey).toMatch(/^v1:/);
  });

  it("allocates unique BST ids for concurrent first logins", async () => {
    const phones = ["9000000001", "9000000002", "9000000003"];
    for (const phone of phones) await h.api.post("/auth/otp/request").send({ phone }).expect(202);
    const results = await Promise.all(
      phones.map((phone) => h.api.post("/auth/otp/verify").send({ phone, code: h.lastCodeFor(phone) }))
    );
    const ids = results.map((r) => r.body.user.bstId);
    expect(new Set(ids).size).toBe(3);
  });

  it("makes each code single-use", async () => {
    await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    const code = h.lastCodeFor(PHONE);
    await h.api.post("/auth/otp/verify").send({ phone: PHONE, code }).expect(200);
    const replay = await h.api.post("/auth/otp/verify").send({ phone: PHONE, code }).expect(400);
    expect(replay.body.error.code).toBe("OTP_INVALID");
  });

  it("counts wrong guesses and locks the code after the limit, even for the right code", async () => {
    await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    const code = h.lastCodeFor(PHONE);
    const wrong = code === "000000" ? "000001" : "000000";
    const first = await h.api.post("/auth/otp/verify").send({ phone: PHONE, code: wrong }).expect(400);
    expect(first.body.error.details.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);
    for (let i = 1; i < MAX_ATTEMPTS; i += 1) {
      await h.api.post("/auth/otp/verify").send({ phone: PHONE, code: wrong }).expect(400);
    }
    const locked = await h.api.post("/auth/otp/verify").send({ phone: PHONE, code }).expect(429);
    expect(locked.body.error.code).toBe("OTP_LOCKED");
  });

  it("rejects an expired code", async () => {
    await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    await OtpChallenge.updateOne({ phone: PHONE }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await h.api.post("/auth/otp/verify").send({ phone: PHONE, code: h.lastCodeFor(PHONE) }).expect(400);
    expect(res.body.error.code).toBe("OTP_EXPIRED");
  });

  it("enforces a resend cooldown and a per-phone hourly send limit", async () => {
    await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(202);
    const cooldown = await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(429);
    expect(cooldown.body.error.code).toBe("OTP_COOLDOWN");
    expect(cooldown.headers["retry-after"]).toBeDefined();

    // Simulate five sends already made in the current window.
    await OtpChallenge.updateOne({ phone: PHONE }, { $set: { sendCount: 5, lastSentAt: new Date(Date.now() - 60_000) } });
    const limited = await h.api.post("/auth/otp/request").send({ phone: PHONE }).expect(429);
    expect(limited.body.error.code).toBe("OTP_SEND_LIMIT");
  });

  it("rate limits OTP requests per IP and phone", async () => {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      await OtpChallenge.deleteMany({});
      statuses.push((await h.api.post("/auth/otp/request").send({ phone: "9123456780" })).status);
    }
    expect(statuses.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
    expect(statuses[5]).toBe(429);
  });

  it("keys rate limits on the client address seen by the trusted proxy, not on spoofable headers", async () => {
    // Behind one proxy (Render), the proxy appends the real client address as the last
    // X-Forwarded-For entry; anything to its left came from the client and is ignored.
    const proxied = buildHarness({ TRUST_PROXY_HOPS: "1" });
    const send = (xff) => proxied.api.post("/auth/otp/request").set("X-Forwarded-For", xff).send({ phone: "9123456781" });
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      await OtpChallenge.deleteMany({});
      statuses.push((await send(`10.0.0.${i}, 203.0.113.9`)).status);
    }
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429]);

    await OtpChallenge.deleteMany({});
    expect((await send("203.0.113.10")).status).toBe(202); // a different client has its own budget
  });

  it("validates input", async () => {
    const res = await h.api.post("/auth/otp/request").send({ phone: "12345" }).expect(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
    expect(res.body.error.details[0].field).toBe("phone");
    await h.api.post("/auth/otp/verify").send({ phone: PHONE, code: "12ab56" }).expect(400);
  });

  it("returns the code in demo mode and says so", async () => {
    const demo = buildHarness({ OTP_PROVIDER: "demo" });
    // Rebuild with the real provider selection rather than the test capture provider.
    const { createApp } = require("../app");
    const app = createApp({ config: demo.config, chain: demo.chain, payments: demo.payments });
    const request = require("supertest")(app);
    const res = await request.post("/auth/otp/request").send({ phone: "9988776655" }).expect(202);
    expect(res.body.demoCode).toMatch(/^\d{6}$/);
    const meta = await request.get("/config").expect(200);
    expect(meta.body.otpDemoMode).toBe(true);
    await request.post("/auth/otp/verify").send({ phone: "9988776655", code: res.body.demoCode }).expect(200);
  });

  it("never reveals a staff account's code in demo mode", async () => {
    const demo = buildHarness({ OTP_PROVIDER: "demo", BOOTSTRAP_ADMIN_PHONES: "9111111111" });
    const { createApp } = require("../app");
    const app = createApp({ config: demo.config, chain: demo.chain, payments: demo.payments });
    const request = require("supertest")(app);

    const admin = await request.post("/auth/otp/request").send({ phone: "9111111111" }).expect(202);
    expect(admin.body.demoCode).toBeUndefined();
    await request.post("/auth/otp/verify").send({ phone: "9111111111", code: "000000" }).expect(400);

    // A customer later promoted to gate staff loses the on-screen code too.
    const first = await request.post("/auth/otp/request").send({ phone: "9222222222" }).expect(202);
    await request.post("/auth/otp/verify").send({ phone: "9222222222", code: first.body.demoCode }).expect(200);
    await User.updateOne({ phone: "9222222222" }, { $set: { roles: ["gate"] } });
    await OtpChallenge.updateOne({ phone: "9222222222" }, { $set: { lastSentAt: new Date(0) } });
    const again = await request.post("/auth/otp/request").send({ phone: "9222222222" }).expect(202);
    expect(again.body.demoCode).toBeUndefined();
  });

  it("grants the admin role to bootstrap admin phones on login", async () => {
    const admin = buildHarness({ BOOTSTRAP_ADMIN_PHONES: "9111111111" });
    await admin.api.post("/auth/otp/request").send({ phone: "9111111111" }).expect(202);
    const res = await admin.api
      .post("/auth/otp/verify")
      .send({ phone: "9111111111", code: admin.lastCodeFor("9111111111") })
      .expect(200);
    expect(res.body.user.roles).toContain("admin");
  });

  it("rejects missing, malformed and forged session tokens", async () => {
    await h.api.get("/auth/me").expect(401);
    await h.api.get("/auth/me").set("Authorization", "Bearer not-a-jwt").expect(401);
    const jwt = require("jsonwebtoken");
    const forged = jwt.sign({}, "some-other-secret-that-is-long-enough", { subject: "BST-2026-00001" });
    const res = await h.api.get("/auth/me").set("Authorization", `Bearer ${forged}`).expect(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });
});
