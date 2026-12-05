const jwt = require("jsonwebtoken");
const Ticket = require("../models/Ticket");
const { startDatabase, stopDatabase, clearDatabase, buildHarness } = require("./helpers/harness");

let h;
let holder;
let staff;
beforeAll(startDatabase);
afterAll(stopDatabase);
beforeEach(async () => {
  await clearDatabase();
  h = buildHarness();
  await h.createEvent();
  holder = await h.login();
  staff = await h.login({ roles: ["gate"] });
  await h.buy(holder, ["W1-1"]);
});

const qrFor = async (user, tokenId = 1) => (await h.api.post(`/tickets/${tokenId}/qr`).set(user.auth).expect(200)).body;
const admit = (user, qrToken) => h.api.post("/gate/admit").set(user.auth).send({ qrToken });

describe("ticket wallet and QR tokens", () => {
  it("never sends a QR secret or any key material to the browser", async () => {
    const res = await h.api.get("/tickets").set(holder.auth).expect(200);
    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/qrSecret|privateKey|encrypted/i);
    expect(res.body.tickets[0]).toMatchObject({ tokenId: 1, seat: "W1-1", resellable: true, isUsed: false });
    expect(res.body.tickets[0].resale).toEqual({ open: true, capBps: 11000, maxPricePaise: 1375000 });
  });

  it("issues short-lived signed QR tokens only to the owner", async () => {
    const qr = await qrFor(holder);
    expect(qr.ttlSeconds).toBe(30);
    const claims = jwt.decode(qr.token);
    expect(claims.sub).toBe("1");
    expect(claims.exp - claims.iat).toBe(30);
    const other = await h.login();
    await h.api.post("/tickets/1/qr").set(other.auth).expect(404);
  });
});

describe("gate admission", () => {
  it("requires authentication and the gate role", async () => {
    const { token } = await qrFor(holder);
    await h.api.post("/gate/admit").send({ qrToken: token }).expect(401);
    const res = await admit(holder, token).expect(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    expect(h.chain.callsTo("admitAndBurn")).toHaveLength(0);
  });

  it("admits a valid ticket once and burns it on-chain", async () => {
    const { token } = await qrFor(holder);
    const res = await admit(staff, token).expect(200);
    expect(res.body).toMatchObject({ status: "ADMITTED", tokenId: 1, seat: "W1-1" });
    expect(h.chain.callsTo("admitAndBurn")).toHaveLength(1);
    const ticket = await Ticket.findOne({ tokenId: 1 }).lean();
    expect(ticket.isUsed).toBe(true);
    expect(ticket.admission.admittedBy).toBe(staff.bstId);
  });

  it("withdraws an open resale listing when the ticket is used", async () => {
    const Listing = require("../models/Listing");
    await h.api.post("/resale/listings").set(holder.auth).send({ tokenId: 1, price: 12000 }).expect(201);
    const { token } = await qrFor(holder);
    await admit(staff, token).expect(200);
    const listing = await Listing.findOne({ tokenId: 1 }).lean();
    expect(listing).toMatchObject({ status: "cancelled", active: false });
  });

  it("makes double entry impossible, including with a fresh QR code", async () => {
    const { token } = await qrFor(holder);
    await admit(staff, token).expect(200);
    const again = await admit(staff, token).expect(409);
    expect(again.body.error.code).toBe("TICKET_USED");
    await h.api.post("/tickets/1/qr").set(holder.auth).expect(409);
    expect(h.chain.callsTo("admitAndBurn")).toHaveLength(1);
  });

  it("admits only one of two simultaneous scans", async () => {
    const { token } = await qrFor(holder);
    const results = await Promise.all([admit(staff, token), admit(staff, token)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(h.chain.callsTo("admitAndBurn")).toHaveLength(1);
  });

  it("rejects forged and expired QR tokens", async () => {
    const forged = jwt.sign({ v: 1, own: holder.bstId }, "an-attacker-guessed-secret-value-123456", {
      subject: "1",
      audience: "blockseat-gate",
      expiresIn: 30,
    });
    expect((await admit(staff, forged).expect(400)).body.error.code).toBe("QR_INVALID");

    const expired = jwt.sign({ v: 1, own: holder.bstId }, h.config.qrTokenSecret, {
      subject: "1",
      audience: "blockseat-gate",
      expiresIn: -60,
    });
    expect((await admit(staff, expired).expect(400)).body.error.code).toBe("QR_EXPIRED");
  });

  it("rejects a QR code issued to the previous owner after a resale", async () => {
    const { token } = await qrFor(holder);
    await Ticket.updateOne({ tokenId: 1 }, { $inc: { qrVersion: 1 } }); // what a completed resale does
    const res = await admit(staff, token).expect(400);
    expect(res.body.error.code).toBe("QR_STALE");
  });

  it("refuses entry when the on-chain owner disagrees with the database", async () => {
    const { token } = await qrFor(holder);
    h.chain.state.tickets.get(1).owner = staff.walletAddress;
    const res = await admit(staff, token).expect(409);
    expect(res.body.error.code).toBe("OWNER_MISMATCH");
  });

  it("releases the admission claim if the burn fails, so the ticket can be scanned again", async () => {
    const { token } = await qrFor(holder);
    h.chain.failNext("admitAndBurn", Object.assign(new Error("rpc down"), { code: "NETWORK_ERROR" }));
    const failed = await admit(staff, token).expect(502);
    expect(failed.body.error.code).toBe("CHAIN_UNAVAILABLE");
    await admit(staff, token).expect(200);
  });
});

describe("public ownership verification", () => {
  it("shows on-chain ownership without exposing BST ids", async () => {
    const res = await h.api.get("/tickets/1/verify").expect(200);
    expect(res.body).toMatchObject({ tokenId: 1, status: "valid", ownerMatches: true, onChainOwner: holder.walletAddress });
    expect(JSON.stringify(res.body)).not.toContain(holder.bstId);
    await h.api.get("/tickets/999/verify").expect(404);
  });
});
