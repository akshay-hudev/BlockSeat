const Event = require("../models/Event");
const { startDatabase, stopDatabase, clearDatabase, buildHarness } = require("./helpers/harness");

let h;
beforeAll(startDatabase);
afterAll(stopDatabase);
beforeEach(async () => {
  await clearDatabase();
  h = buildHarness();
});

describe("platform", () => {
  it("serves liveness and readiness", async () => {
    await h.api.get("/health").expect(200, { status: "ok" });
    const ready = await h.api.get("/ready").expect(200);
    expect(ready.body.checks).toEqual({ database: "up", chain: "up" });
    h.chain.state.ready = false;
    const notReady = await h.api.get("/ready").expect(503);
    expect(notReady.body.checks.chain).toBe("down");
  });

  it("sets security headers and a request id", async () => {
    const res = await h.api.get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-request-id"]).toMatch(/^[\w-]{8,}$/);
  });

  it("only allows configured CORS origins", async () => {
    const allowed = await h.api.get("/events").set("Origin", "http://localhost:3000");
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    const denied = await h.api.get("/events").set("Origin", "https://evil.example");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("returns the standard error shape for unknown routes and bad JSON", async () => {
    const missing = await h.api.get("/nope").expect(404);
    expect(missing.body).toMatchObject({ error: { code: "NOT_FOUND" }, requestId: expect.any(String) });
    const bad = await h.api.post("/auth/otp/request").set("Content-Type", "application/json").send("{bad").expect(400);
    expect(bad.body.error.code).toBe("INVALID_JSON");
  });

  it("no longer exposes the old debug and unauthenticated endpoints", async () => {
    await h.api.get("/tickets/public/list/all").expect(404);
    await h.api.post("/gate/burn").send({ tokenId: 1 }).expect(404);
    await h.api.post("/payment/verify").send({}).expect(404);
  });

  it("exposes public client configuration without secrets", async () => {
    const res = await h.api.get("/config").expect(200);
    expect(res.body).toMatchObject({ otpDemoMode: false, razorpayKeyId: "rzp_test_fakekey", chainId: 31337 });
    expect(JSON.stringify(res.body)).not.toMatch(/secret/i);
  });
});

describe("events and admin", () => {
  it("lists events with live availability and the resale policy", async () => {
    await h.createEvent();
    const res = await h.api.get("/events").expect(200);
    expect(res.body.events[0]).toMatchObject({
      eventId: "Match-001",
      onSale: true,
      availableSeats: 96,
      minPrice: 2500,
      maxPrice: 12500,
      resale: { capBps: 11000, open: true },
    });
    const detail = await h.api.get("/events/Match-001").expect(200);
    expect(detail.body.seats).toHaveLength(96);
    expect(detail.body.seats.find((s) => s.seatId === "E1-1").resellable).toBe(false);
  });

  it("lets only admins create events, and registers them on-chain", async () => {
    const user = await h.login();
    const body = { eventId: "Match-007", name: "RCB vs MI", date: new Date(Date.now() + 86400000).toISOString(), resaleCapBps: 12000 };
    await h.api.post("/admin/events").set(user.auth).send(body).expect(403);
    const admin = await h.login({ roles: ["admin"] });
    const res = await h.api.post("/admin/events").set(admin.auth).send(body).expect(201);
    expect(res.body.event.chain.status).toBe("created");
    expect(h.chain.callsTo("createEvent")[0].args).toMatchObject({ eventId: "Match-007", resaleCapBps: 12000, maxPerWallet: 4 });
    await h.api.post("/admin/events").set(admin.auth).send(body).expect(409);
  });

  it("validates the organizer's cap bounds", async () => {
    const admin = await h.login({ roles: ["admin"] });
    const body = { eventId: "Match-008", name: "RCB vs KKR", date: new Date(Date.now() + 86400000).toISOString(), resaleCapBps: 25000 };
    const res = await h.api.post("/admin/events").set(admin.auth).send(body).expect(400);
    expect(res.body.error.details[0].field).toBe("resaleCapBps");
  });

  it("lets the event's organizer, and nobody else, change its resale policy", async () => {
    const organizer = await h.login({ roles: ["organizer"] });
    const otherOrganizer = await h.login({ roles: ["organizer"] });
    await h.createEvent({ organizerBstIds: [organizer.bstId] });
    const policy = { resaleCapBps: 10500, resaleOpen: false };
    await h.api.patch("/events/Match-001/resale-policy").set(otherOrganizer.auth).send(policy).expect(403);
    const res = await h.api.patch("/events/Match-001/resale-policy").set(organizer.auth).send(policy).expect(200);
    expect(res.body.event.resale).toEqual({ capBps: 10500, open: false });
    expect(h.chain.callsTo("setResalePolicy")).toHaveLength(1);
    expect((await Event.findOne({ eventId: "Match-001" }).lean()).resaleCapBps).toBe(10500);
  });

  it("lets admins grant and revoke staff roles", async () => {
    const admin = await h.login({ roles: ["admin"] });
    const user = await h.login();
    const res = await h.api.post("/admin/roles").set(admin.auth).send({ bstId: user.bstId, role: "gate", grant: true }).expect(200);
    expect(res.body.user.roles).toEqual(["gate"]);
    await h.api.post("/admin/roles").set(user.auth).send({ bstId: user.bstId, role: "admin", grant: true }).expect(403);
    await h.api.post("/admin/roles").set(admin.auth).send({ bstId: user.bstId, role: "gate", grant: false }).expect(200);
  });
});
