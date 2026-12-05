// Purchases must complete without a Razorpay webhook: the reconciler finds payments the browser
// never confirmed and retries fulfilment that failed while the chain was down.
const Order = require("../models/Order");
const Listing = require("../models/Listing");
const Ticket = require("../models/Ticket");
const { createReconciler, GRACE_MS } = require("../services/reconciler");
const { logger } = require("../config/logger");
const { startDatabase, stopDatabase, clearDatabase, buildHarness } = require("./helpers/harness");

let h;
let buyer;
let reconciler;
beforeAll(startDatabase);
afterAll(stopDatabase);
beforeEach(async () => {
  await clearDatabase();
  h = buildHarness();
  await h.createEvent();
  buyer = await h.login();
  reconciler = createReconciler({ ...h.deps, logger });
});

const later = () => new Date(Date.now() + GRACE_MS + 1000);

async function createOrder(user, seatIds) {
  const res = await h.api
    .post("/orders")
    .set(user.auth)
    .set("X-BlockSeat-Queue-Pass", await h.queuePass(user))
    .send({ eventId: "Match-001", seatIds })
    .expect(201);
  return res.body.order.orderId;
}

describe("reconciliation without webhooks", () => {
  it("mints a paid order whose buyer never returned from checkout", async () => {
    const orderId = await createOrder(buyer, ["S1-1"]);
    h.razorpay.pay(orderId);

    await reconciler.runOnce(new Date()); // inside the grace period: leave it to the browser
    expect((await Order.findOne({ razorpayOrderId: orderId }).lean()).status).toBe("created");

    await reconciler.runOnce(later());
    const order = await Order.findOne({ razorpayOrderId: orderId }).lean();
    expect(order.status).toBe("fulfilled");
    expect(await Ticket.countDocuments({ ownerBstId: buyer.bstId })).toBe(1);
  });

  it("leaves unpaid orders alone", async () => {
    const orderId = await createOrder(buyer, ["S1-2"]);
    await reconciler.runOnce(later());
    expect((await Order.findOne({ razorpayOrderId: orderId }).lean()).status).toBe("created");
    expect(h.chain.callsTo("mint")).toHaveLength(0);
  });

  it("retries a paid order that failed while the chain was down, once", async () => {
    const orderId = await createOrder(buyer, ["S1-3"]);
    const paymentId = h.razorpay.pay(orderId);
    h.chain.failNext("mint", Object.assign(new Error("rpc timeout"), { code: "TIMEOUT" }));
    const first = await h.api.post(`/orders/${orderId}/confirm`).set(buyer.auth).send(h.checkoutResult(orderId, paymentId));
    expect(first.body.order.status).toBe("failed");

    await reconciler.runOnce(later());
    await reconciler.runOnce(later());
    expect((await Order.findOne({ razorpayOrderId: orderId }).lean()).status).toBe("fulfilled");
    expect(await Ticket.countDocuments()).toBe(1);
  });

  it("completes a paid resale that was never confirmed", async () => {
    await h.buy(buyer, ["S1-1"]);
    const reseller = buyer;
    const nextBuyer = await h.login();
    const listed = await h.api.post("/resale/listings").set(reseller.auth).send({ tokenId: 1, price: 9000 }).expect(201);
    const reserved = await h.api
      .post(`/resale/listings/${listed.body.listing.id}/order`)
      .set(nextBuyer.auth)
      .set("X-BlockSeat-Queue-Pass", await h.queuePass(nextBuyer))
      .expect(201);
    h.razorpay.pay(reserved.body.order.orderId);

    await reconciler.runOnce(later());
    expect((await Listing.findById(listed.body.listing.id).lean()).status).toBe("sold");
    expect((await Ticket.findOne({ tokenId: 1 }).lean()).ownerBstId).toBe(nextBuyer.bstId);
  });
});
