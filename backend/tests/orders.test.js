const Order = require("../models/Order");
const Seat = require("../models/Seat");
const Ticket = require("../models/Ticket");
const { hmacHex } = require("../services/payments");
const { startDatabase, stopDatabase, clearDatabase, buildHarness } = require("./helpers/harness");

let h;
let buyer;
beforeAll(startDatabase);
afterAll(stopDatabase);
beforeEach(async () => {
  await clearDatabase();
  h = buildHarness();
  await h.createEvent();
  buyer = await h.login();
});

async function createOrder(user, seatIds, status, extra = {}) {
  return h.api
    .post("/orders")
    .set(user.auth)
    .set("X-BlockSeat-Queue-Pass", await h.queuePass(user))
    .send({ eventId: "Match-001", seatIds, ...extra })
    .expect(status);
}

describe("primary sale", () => {
  it("requires a waiting-room pass", async () => {
    const res = await h.api.post("/orders").set(buyer.auth).send({ eventId: "Match-001", seatIds: ["W1-1"] }).expect(403);
    expect(res.body.error.code).toBe("WAITING_ROOM_REQUIRED");
  });

  it("prices the order from the database and ignores client-supplied prices and token ids", async () => {
    const res = await createOrder(buyer, ["W1-1", "E2-1"], 201, { faceValue: 1, tokenId: 999, amount: 1 });
    expect(res.body.order.amountPaise).toBe((12500 + 3500) * 100);
    const rzpOrder = h.razorpay.orderStore.get(res.body.order.orderId);
    expect(rzpOrder.amount).toBe((12500 + 3500) * 100);
    expect(res.body.razorpayKeyId).toBe("rzp_test_fakekey");
  });

  it("holds seats so a second buyer cannot take them", async () => {
    await createOrder(buyer, ["S1-1"], 201);
    const other = await h.login();
    const res = await createOrder(other, ["S1-1"], 409);
    expect(res.body.error.code).toBe("SEAT_UNAVAILABLE");
  });

  it("releases every held seat when one requested seat is unavailable", async () => {
    const other = await h.login();
    await createOrder(other, ["S1-2"], 201);
    await createOrder(buyer, ["S1-1", "S1-2"], 409);
    const seat = await Seat.findOne({ eventId: "Match-001", seatId: "S1-1" }).lean();
    expect(seat.status).toBe("available");
  });

  it("does not mint when the payment signature is forged", async () => {
    const created = await createOrder(buyer, ["W1-1"], 201);
    const orderId = created.body.order.orderId;
    const paymentId = h.razorpay.pay(orderId);
    const res = await h.api
      .post(`/orders/${orderId}/confirm`)
      .set(buyer.auth)
      .send({ razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: "0".repeat(64) })
      .expect(400);
    expect(res.body.error.code).toBe("PAYMENT_INVALID");
    expect(h.chain.callsTo("mint")).toHaveLength(0);
  });

  it("does not mint when the captured amount differs from the order", async () => {
    const created = await createOrder(buyer, ["W1-1"], 201);
    const orderId = created.body.order.orderId;
    const paymentId = h.razorpay.pay(orderId, { amount: 100 });
    const res = await h.api.post(`/orders/${orderId}/confirm`).set(buyer.auth).send(h.checkoutResult(orderId, paymentId)).expect(400);
    expect(res.body.error.code).toBe("PAYMENT_INVALID");
    expect(h.chain.callsTo("mint")).toHaveLength(0);
  });

  it("does not let another user confirm someone else's order", async () => {
    const created = await createOrder(buyer, ["W1-1"], 201);
    const orderId = created.body.order.orderId;
    const paymentId = h.razorpay.pay(orderId);
    const other = await h.login();
    await h.api.post(`/orders/${orderId}/confirm`).set(other.auth).send(h.checkoutResult(orderId, paymentId)).expect(404);
  });

  it("mints with a server-allocated token id after a verified payment", async () => {
    const order = await h.buy(buyer, ["W1-1", "E1-3"]);
    expect(order.status).toBe("fulfilled");
    const mints = h.chain.callsTo("mint");
    expect(mints).toHaveLength(2);
    expect(mints.map((m) => m.args.tokenId)).toEqual([1, 2]);
    expect(mints[0].args).toMatchObject({ to: buyer.walletAddress, seat: "W1-1", faceValuePaise: 1250000, resellable: true });
    // Fan Zone row E1 is a concession row: minted as non-resellable.
    expect(mints[1].args).toMatchObject({ seat: "E1-3", faceValuePaise: 250000, resellable: false });

    const tickets = await Ticket.find({ ownerBstId: buyer.bstId }).lean();
    expect(tickets).toHaveLength(2);
    const seat = await Seat.findOne({ eventId: "Match-001", seatId: "W1-1" }).lean();
    expect(seat.status).toBe("sold");
  });

  it("is idempotent: confirming twice and a webhook redelivery mint exactly once", async () => {
    const order = await h.buy(buyer, ["N2-2"]);
    const result = h.checkoutResult(order.orderId, order.paymentId);
    await h.api.post(`/orders/${order.orderId}/confirm`).set(buyer.auth).send(result).expect(200);
    await h.deps.orders.handleCapturedPayment({ razorpayOrderId: order.orderId, paymentId: order.paymentId });
    expect(h.chain.callsTo("mint")).toHaveLength(1);
    expect(await Ticket.countDocuments()).toBe(1);
  });

  it("rejects a second, different payment for an already-paid order", async () => {
    const order = await h.buy(buyer, ["N2-3"]);
    const otherPayment = h.razorpay.pay(order.orderId);
    const res = await h.api
      .post(`/orders/${order.orderId}/confirm`)
      .set(buyer.auth)
      .send(h.checkoutResult(order.orderId, otherPayment))
      .expect(409);
    expect(res.body.error.code).toBe("PAYMENT_MISMATCH");
  });

  it("keeps a paid order retryable when the chain is down, and reuses the same token id", async () => {
    const created = await createOrder(buyer, ["S3-3"], 201);
    const orderId = created.body.order.orderId;
    const paymentId = h.razorpay.pay(orderId);
    h.chain.failNext("mint", Object.assign(new Error("rpc timeout"), { code: "TIMEOUT" }));

    const first = await h.api.post(`/orders/${orderId}/confirm`).set(buyer.auth).send(h.checkoutResult(orderId, paymentId)).expect(200);
    expect(first.body.order.status).toBe("failed");

    const retry = await h.api.post(`/orders/${orderId}/confirm`).set(buyer.auth).send(h.checkoutResult(orderId, paymentId)).expect(200);
    expect(retry.body.order.status).toBe("fulfilled");
    const tokenIds = h.chain.callsTo("mint").map((m) => m.args.tokenId);
    expect(tokenIds).toEqual([1, 1]);
    expect(await Ticket.countDocuments()).toBe(1);
  });

  it("refunds a seat the contract rejects permanently", async () => {
    const created = await createOrder(buyer, ["S2-1"], 201);
    const orderId = created.body.order.orderId;
    const paymentId = h.razorpay.pay(orderId);
    const { revert } = require("./helpers/fakeChain");
    h.chain.failNext("mint", revert("WalletLimitReached"));
    const res = await h.api.post(`/orders/${orderId}/confirm`).set(buyer.auth).send(h.checkoutResult(orderId, paymentId)).expect(200);
    expect(res.body.order.status).toBe("refunded");
    expect(res.body.order.refundedPaise).toBe(900000);
    expect(h.razorpay.refunds).toEqual([expect.objectContaining({ paymentId, amount: 900000 })]);
  });

  it("refunds instead of minting when the seat hold expired and someone else bought the seat", async () => {
    const created = await createOrder(buyer, ["W2-2"], 201);
    const orderId = created.body.order.orderId;
    await Seat.updateOne({ seatId: "W2-2" }, { $set: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const other = await h.login();
    await h.buy(other, ["W2-2"]);

    const paymentId = h.razorpay.pay(orderId);
    const res = await h.api.post(`/orders/${orderId}/confirm`).set(buyer.auth).send(h.checkoutResult(orderId, paymentId)).expect(200);
    expect(res.body.order.status).toBe("refunded");
    expect(h.chain.callsTo("mint")).toHaveLength(1); // only the other buyer's mint
  });

  it("enforces the per-event ticket limit across tickets and open orders", async () => {
    await h.buy(buyer, ["N1-1", "N1-2"]);
    await createOrder(buyer, ["N1-3"], 201);
    const res = await createOrder(buyer, ["N1-4", "N1-5"], 409);
    expect(res.body.error.code).toBe("WALLET_LIMIT");
  });

  it("does not sell tickets for an event that is not on-chain yet", async () => {
    h.chain.createEvent = async () => {
      throw Object.assign(new Error("rpc down"), { code: "NETWORK_ERROR" });
    };
    await expect(h.createEvent({ eventId: "Match-002" })).rejects.toThrow();
    const res = await h.api
      .post("/orders")
      .set(buyer.auth)
      .set("X-BlockSeat-Queue-Pass", await h.queuePass(buyer))
      .send({ eventId: "Match-002", seatIds: ["W1-1"] })
      .expect(409);
    expect(res.body.error.code).toBe("EVENT_NOT_ON_SALE");
  });

  it("releases holds if Razorpay is unavailable", async () => {
    h.razorpay.orderStore.failNext = true;
    const res = await createOrder(buyer, ["W3-3"], 502);
    expect(res.body.error.code).toBe("PAYMENT_PROVIDER_ERROR");
    expect((await Seat.findOne({ seatId: "W3-3" }).lean()).status).toBe("available");
  });

  it("lets the buyer poll their own order only", async () => {
    const order = await h.buy(buyer, ["S1-5"]);
    const mine = await h.api.get(`/orders/${order.orderId}`).set(buyer.auth).expect(200);
    expect(mine.body.order.seats[0].tokenId).toBe(1);
    const other = await h.login();
    await h.api.get(`/orders/${order.orderId}`).set(other.auth).expect(404);
  });
});

describe("Razorpay webhook", () => {
  const send = (body, signature) =>
    h.api.post("/webhooks/razorpay").set("Content-Type", "application/json").set("X-Razorpay-Signature", signature).send(body);

  it("rejects an unsigned or wrongly signed webhook", async () => {
    const res = await send(JSON.stringify({ event: "payment.captured" }), "bad").expect(401);
    expect(res.body.error.code).toBe("WEBHOOK_SIGNATURE_INVALID");
  });

  it("fulfils an order when the buyer never returned from checkout", async () => {
    const created = await createOrder(buyer, ["E3-1"], 201);
    const orderId = created.body.order.orderId;
    const paymentId = h.razorpay.pay(orderId);
    const body = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: paymentId, order_id: orderId } } },
    });
    await send(body, hmacHex(h.config.razorpay.webhookSecret, body)).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const order = await Order.findOne({ razorpayOrderId: orderId }).lean();
    expect(order.status).toBe("fulfilled");
    expect(h.chain.callsTo("mint")).toHaveLength(1);
  });
});
