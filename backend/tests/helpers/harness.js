// Spins up the real app against mongodb-memory-server with a fake chain and fake Razorpay client.
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { loadConfig } = require("../../config/env");
const { createApp } = require("../../app");
const { createPaymentService, hmacHex } = require("../../services/payments");
const User = require("../../models/User");
const { createFakeChain } = require("./fakeChain");
const { createFakeRazorpay } = require("./fakeRazorpay");
const { testEnv } = require("./testEnv");

let mongo;
let phoneCounter = 0;

async function startDatabase() {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.syncIndexes()));
}

async function stopDatabase() {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
}

async function clearDatabase() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
}

function buildHarness(envOverrides = {}) {
  const config = loadConfig({ ...testEnv, ...envOverrides });
  const chain = createFakeChain();
  const razorpay = createFakeRazorpay();
  const payments = createPaymentService(config.razorpay, razorpay);
  const sentCodes = [];
  const otpProvider = {
    name: "test",
    revealsCode: false,
    send: async (phone, code) => {
      sentCodes.push({ phone, code });
    },
  };
  const app = createApp({ config, chain, payments, otpProvider });
  const api = request(app);
  const deps = app.locals.deps;

  const lastCodeFor = (phone) => [...sentCodes].reverse().find((s) => s.phone === phone)?.code;

  async function login({ roles = [] } = {}) {
    phoneCounter += 1;
    const phone = `9${String(100000000 + phoneCounter).slice(-9)}`;
    await api.post("/auth/otp/request").send({ phone }).expect(202);
    const res = await api.post("/auth/otp/verify").send({ phone, code: lastCodeFor(phone) }).expect(200);
    if (roles.length) await User.updateOne({ bstId: res.body.user.bstId }, { $set: { roles } });
    return { phone, token: res.body.token, ...res.body.user, auth: { Authorization: `Bearer ${res.body.token}` } };
  }

  async function createEvent(overrides = {}) {
    return deps.events.createEvent({
      eventId: "Match-001",
      name: "Royal Challengers Bengaluru vs Chennai Super Kings",
      date: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      resaleCapBps: 11000,
      resaleOpen: true,
      maxPerWallet: 4,
      ...overrides,
    });
  }

  async function queuePass(user) {
    const res = await api.post("/queue/join").set(user.auth).expect(200);
    return res.body.queuePass;
  }

  function checkoutResult(orderId, paymentId) {
    return {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: hmacHex(config.razorpay.keySecret, `${orderId}|${paymentId}`),
    };
  }

  /** Full primary purchase through the API; returns the confirmed order. */
  async function buy(user, seatIds, eventId = "Match-001") {
    const created = await api
      .post("/orders")
      .set(user.auth)
      .set("X-BlockSeat-Queue-Pass", await queuePass(user))
      .send({ eventId, seatIds })
      .expect(201);
    const orderId = created.body.order.orderId;
    const paymentId = razorpay.pay(orderId);
    const confirmed = await api.post(`/orders/${orderId}/confirm`).set(user.auth).send(checkoutResult(orderId, paymentId)).expect(200);
    return { ...confirmed.body.order, paymentId };
  }

  return { app, api, config, chain, razorpay, payments, deps, sentCodes, lastCodeFor, login, createEvent, queuePass, checkoutResult, buy };
}

module.exports = { startDatabase, stopDatabase, clearDatabase, buildHarness };
