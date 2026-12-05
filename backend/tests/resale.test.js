const { ethers } = require("ethers");
const Ticket = require("../models/Ticket");
const Listing = require("../models/Listing");
const { RESALE_AUTHORIZATION_TYPES } = require("../services/wallets");
const { revert } = require("./helpers/fakeChain");
const { startDatabase, stopDatabase, clearDatabase, buildHarness } = require("./helpers/harness");

let h;
let seller;
let buyer;
beforeAll(startDatabase);
afterAll(stopDatabase);
beforeEach(async () => {
  await clearDatabase();
  h = buildHarness();
  await h.createEvent(); // cap 110%
  seller = await h.login();
  buyer = await h.login();
  await h.buy(seller, ["S1-1", "E1-1"]); // token 1: Rs 9,000 resellable; token 2: concession, soulbound
});

const list = (user, body) => h.api.post("/resale/listings").set(user.auth).send(body);

async function purchase(user, listingId) {
  const reserved = await h.api
    .post(`/resale/listings/${listingId}/order`)
    .set(user.auth)
    .set("X-BlockSeat-Queue-Pass", await h.queuePass(user))
    .expect(201);
  const orderId = reserved.body.order.orderId;
  const paymentId = h.razorpay.pay(orderId);
  return { orderId, paymentId, reserved: reserved.body };
}

describe("listing rules (enforced before any payment)", () => {
  it("rejects a price above the organizer's cap and reports the cap", async () => {
    const res = await list(seller, { tokenId: 1, price: 9901 }).expect(422);
    expect(res.body.error.code).toBe("PRICE_ABOVE_CAP");
    expect(res.body.error.details).toEqual({ capPaise: 990000, resaleCapBps: 11000 });
  });

  it("accepts a price exactly at the cap", async () => {
    const res = await list(seller, { tokenId: 1, price: 9900 }).expect(201);
    expect(res.body.listing.pricePaise).toBe(990000);
  });

  it("refuses to list a non-resellable seat through the API (the old UI-only rule)", async () => {
    const res = await list(seller, { tokenId: 2, price: 2500 }).expect(403);
    expect(res.body.error.code).toBe("SEAT_NOT_RESELLABLE");
    const offer = await list(seller, { tokenId: 2, price: 2500, buyerBstId: buyer.bstId }).expect(403);
    expect(offer.body.error.code).toBe("SEAT_NOT_RESELLABLE");
  });

  it("only lets the owner list, and only an unused ticket", async () => {
    const notOwner = await list(buyer, { tokenId: 1, price: 9000 }).expect(403);
    expect(notOwner.body.error.code).toBe("NOT_TICKET_OWNER");
    await Ticket.updateOne({ tokenId: 1 }, { $set: { isUsed: true } });
    const used = await list(seller, { tokenId: 1, price: 9000 }).expect(409);
    expect(used.body.error.code).toBe("TICKET_USED");
  });

  it("rejects listings while the organizer has closed resale", async () => {
    await h.deps.events.updateResalePolicy("Match-001", { resaleCapBps: 11000, resaleOpen: false });
    const res = await list(seller, { tokenId: 1, price: 9000 }).expect(409);
    expect(res.body.error.code).toBe("RESALE_CLOSED");
  });

  it("allows one active listing per ticket", async () => {
    await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    const res = await list(seller, { tokenId: 1, price: 8000 }).expect(409);
    expect(res.body.error.code).toBe("ALREADY_LISTED");
  });

  it("signs the listing with the seller's custodial key using EIP-712", async () => {
    const res = await list(seller, { tokenId: 1, price: 9500 }).expect(201);
    const listing = await Listing.findById(res.body.listing.id).lean();
    const { signature, ...auth } = listing.authorization;
    const signer = ethers.verifyTypedData(h.chain.domain, RESALE_AUTHORIZATION_TYPES, auth, signature);
    expect(signer).toBe(seller.walletAddress);
    expect(auth).toMatchObject({ tokenId: "1", buyer: ethers.ZeroAddress, price: "950000", nonce: "0" });
  });
});

describe("purchase", () => {
  it("transfers the ticket through the contract and invalidates the seller's QR codes", async () => {
    const created = await list(seller, { tokenId: 1, price: 9900 }).expect(201);
    const { orderId, paymentId, reserved } = await purchase(buyer, created.body.listing.id);
    expect(reserved.order.amountPaise).toBe(990000);

    const res = await h.api
      .post(`/resale/listings/${created.body.listing.id}/confirm`)
      .set(buyer.auth)
      .send(h.checkoutResult(orderId, paymentId))
      .expect(200);
    expect(res.body.listing.status).toBe("sold");

    const [call] = h.chain.callsTo("resell");
    expect(call.args.to).toBe(buyer.walletAddress);
    expect(call.args.paymentRef).toBe(h.chain.paymentRef(paymentId));

    const ticket = await Ticket.findOne({ tokenId: 1 }).lean();
    expect(ticket.ownerBstId).toBe(buyer.bstId);
    expect(ticket.qrVersion).toBe(2);
    expect(ticket.transferCount).toBe(1);
    expect(await h.chain.ownerOf(1)).toBe(buyer.walletAddress);
  });

  it("is idempotent when confirmed twice", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    const { orderId, paymentId } = await purchase(buyer, created.body.listing.id);
    const body = h.checkoutResult(orderId, paymentId);
    await h.api.post(`/resale/listings/${created.body.listing.id}/confirm`).set(buyer.auth).send(body).expect(200);
    await h.api.post(`/resale/listings/${created.body.listing.id}/confirm`).set(buyer.auth).send(body).expect(200);
    const ticket = await Ticket.findOne({ tokenId: 1 }).lean();
    expect(ticket.transferCount).toBe(1);
  });

  it("lets only one buyer reserve a listing at a time", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    await purchase(buyer, created.body.listing.id);
    const third = await h.login();
    const res = await h.api
      .post(`/resale/listings/${created.body.listing.id}/order`)
      .set(third.auth)
      .set("X-BlockSeat-Queue-Pass", await h.queuePass(third))
      .expect(409);
    expect(res.body.error.code).toBe("LISTING_UNAVAILABLE");
  });

  it("refunds a buyer whose lapsed reservation was taken over", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    const first = await purchase(buyer, created.body.listing.id);
    await Listing.updateOne({ _id: created.body.listing.id }, { $set: { reservedUntil: new Date(Date.now() - 1000) } });
    const third = await h.login();
    await purchase(third, created.body.listing.id);

    const res = await h.api
      .post(`/resale/listings/${created.body.listing.id}/confirm`)
      .set(buyer.auth)
      .send(h.checkoutResult(first.orderId, first.paymentId))
      .expect(409);
    expect(res.body.error.details.refunded).toBe(true);
    expect(h.razorpay.refunds[0]).toMatchObject({ paymentId: first.paymentId, amount: 900000 });
    expect(h.chain.callsTo("resell")).toHaveLength(0);
  });

  it("cancels a listing at reservation time if the organizer lowered the cap below its price", async () => {
    const created = await list(seller, { tokenId: 1, price: 9900 }).expect(201);
    await h.deps.events.updateResalePolicy("Match-001", { resaleCapBps: 10000, resaleOpen: true });
    const res = await h.api
      .post(`/resale/listings/${created.body.listing.id}/order`)
      .set(buyer.auth)
      .set("X-BlockSeat-Queue-Pass", await h.queuePass(buyer))
      .expect(409);
    expect(res.body.error.code).toBe("LISTING_UNAVAILABLE");
    expect((await Listing.findById(created.body.listing.id).lean()).status).toBe("cancelled");
  });

  it("refunds and fails the listing when the contract rejects the resale", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    const { orderId, paymentId } = await purchase(buyer, created.body.listing.id);
    h.chain.failNext("resell", revert("ResaleClosed"));
    const res = await h.api
      .post(`/resale/listings/${created.body.listing.id}/confirm`)
      .set(buyer.auth)
      .send(h.checkoutResult(orderId, paymentId))
      .expect(409);
    expect(res.body.error.code).toBe("RESALE_REJECTED");
    expect(h.razorpay.refunds).toHaveLength(1);
    expect((await Ticket.findOne({ tokenId: 1 }).lean()).ownerBstId).toBe(seller.bstId);
  });

  it("refunds a payment that lost the race for a listing to another payment", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    const { orderId, paymentId } = await purchase(buyer, created.body.listing.id);
    await Listing.updateOne({ _id: created.body.listing.id }, { $set: { status: "paid", paymentId: "pay_someone_else" } });
    const res = await h.api
      .post(`/resale/listings/${created.body.listing.id}/confirm`)
      .set(buyer.auth)
      .send(h.checkoutResult(orderId, paymentId))
      .expect(409);
    expect(res.body.error.code).toBe("LISTING_UNAVAILABLE");
    expect(h.razorpay.refunds.map((r) => r.paymentId)).toContain(paymentId);
    expect(h.chain.callsTo("resell")).toHaveLength(0);
  });

  it("keeps a paid resale retryable when the chain is unavailable", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    const { orderId, paymentId } = await purchase(buyer, created.body.listing.id);
    h.chain.failNext("resell", Object.assign(new Error("rpc down"), { code: "NETWORK_ERROR" }));
    const body = h.checkoutResult(orderId, paymentId);
    const first = await h.api.post(`/resale/listings/${created.body.listing.id}/confirm`).set(buyer.auth).send(body).expect(502);
    expect(first.body.error.code).toBe("CHAIN_UNAVAILABLE");
    await h.api.post(`/resale/listings/${created.body.listing.id}/confirm`).set(buyer.auth).send(body).expect(200);
    expect((await Ticket.findOne({ tokenId: 1 }).lean()).ownerBstId).toBe(buyer.bstId);
  });

  it("restricts a private offer to the named buyer", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000, buyerBstId: buyer.bstId }).expect(201);
    expect(created.body.listing.private).toBe(true);
    const publicList = await h.api.get("/resale/listings").query({ eventId: "Match-001" }).expect(200);
    expect(publicList.body.listings).toHaveLength(0);

    const stranger = await h.login();
    await h.api
      .post(`/resale/listings/${created.body.listing.id}/order`)
      .set(stranger.auth)
      .set("X-BlockSeat-Queue-Pass", await h.queuePass(stranger))
      .expect(409);

    const offers = await h.api.get("/resale/listings/mine").set(buyer.auth).expect(200);
    expect(offers.body.offers).toHaveLength(1);
    await h.api.post(`/resale/listings/${created.body.listing.id}/decline`).set(buyer.auth).expect(200);
  });

  it("does not let a seller buy their own listing, and lets them cancel it", async () => {
    const created = await list(seller, { tokenId: 1, price: 9000 }).expect(201);
    await h.api
      .post(`/resale/listings/${created.body.listing.id}/order`)
      .set(seller.auth)
      .set("X-BlockSeat-Queue-Pass", await h.queuePass(seller))
      .expect(409);
    await h.api.delete(`/resale/listings/${created.body.listing.id}`).set(seller.auth).expect(200);
    const after = await h.api.get("/resale/listings").query({ eventId: "Match-001" }).expect(200);
    expect(after.body.listings).toHaveLength(0);
  });
});
