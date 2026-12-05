// Primary sale: hold seats -> Razorpay order -> verified payment -> idempotent mint.
//
// The amount always comes from the seat prices in the database. Minting happens only after the
// Razorpay signature and the captured payment are verified, and it is keyed by the order: token
// ids are allocated once and stored on the order before any transaction is sent, the chain call
// is skipped if the token already exists, and a per-order lock stops the browser confirmation and
// the webhook from fulfilling the same order concurrently.
const crypto = require("crypto");
const Event = require("../models/Event");
const Seat = require("../models/Seat");
const Order = require("../models/Order");
const Ticket = require("../models/Ticket");
const errors = require("../lib/errors");
const { toPaise } = require("../lib/money");
const { nextSequence } = require("../lib/sequence");
const { revertName } = require("./chain");
const { logger } = require("../config/logger");

const FULFILMENT_LOCK_MS = 2 * 60 * 1000;
// Reverts that will never succeed on retry. Anything else (RPC down, timeouts) leaves the order
// in "failed" so a later confirmation or webhook delivery retries it.
const PERMANENT_MINT_ERRORS = new Set(["WalletLimitReached", "SeatAlreadyIssued", "TokenAlreadyIssued", "EventNotFound"]);
const OPEN_ORDER_STATES = ["created", "paid", "fulfilling", "failed"];

function createOrderService({ chain, payments, seatHoldMinutes }) {
  const releaseSeats = (eventId, orderRef) =>
    Seat.updateMany(
      { eventId, orderRef, status: "held" },
      { $set: { status: "available", orderRef: null, holdExpiresAt: null } }
    );

  async function seatsCommitted(bstId, eventId) {
    const now = new Date();
    const [held, openOrders] = await Promise.all([
      Ticket.countDocuments({ ownerBstId: bstId, eventId, isUsed: false }),
      Order.find({ buyerBstId: bstId, eventId, status: { $in: OPEN_ORDER_STATES } }).lean(),
    ]);
    const pending = openOrders
      .filter((order) => order.status !== "created" || order.holdExpiresAt > now)
      .reduce((sum, order) => sum + order.seats.filter((seat) => seat.status === "pending").length, 0);
    return held + pending;
  }

  async function createOrder({ user, eventId, seatIds }) {
    const event = await Event.findOne({ eventId }).lean();
    if (!event) throw errors.notFound("Event not found");
    if (event.chain?.status !== "created") throw errors.conflict("Tickets are not on sale yet", undefined, "EVENT_NOT_ON_SALE");
    if (event.date <= new Date()) throw errors.conflict("Sales have closed for this event", undefined, "SALES_CLOSED");

    const requested = [...new Set(seatIds)];
    const committed = await seatsCommitted(user.bstId, eventId);
    if (committed + requested.length > event.maxPerWallet) {
      throw errors.conflict(
        `You can hold at most ${event.maxPerWallet} tickets for this event`,
        { limit: event.maxPerWallet, alreadyCommitted: committed },
        "WALLET_LIMIT"
      );
    }

    const orderRef = crypto.randomUUID();
    const holdExpiresAt = new Date(Date.now() + seatHoldMinutes * 60 * 1000);
    const held = [];
    for (const seatId of requested) {
      const seat = await Seat.findOneAndUpdate(
        {
          eventId,
          seatId,
          $or: [{ status: "available" }, { status: "held", holdExpiresAt: { $lte: new Date() } }],
        },
        { $set: { status: "held", orderRef, holdExpiresAt } },
        { new: true }
      ).lean();
      if (!seat) {
        await releaseSeats(eventId, orderRef);
        throw errors.conflict(`Seat ${seatId} is not available`, { seatId }, "SEAT_UNAVAILABLE");
      }
      held.push(seat);
    }

    const amountPaise = held.reduce((sum, seat) => sum + toPaise(seat.price), 0);
    let razorpayOrder;
    try {
      razorpayOrder = await payments.createOrder({ amountPaise, receipt: orderRef, notes: { kind: "primary", orderRef } });
    } catch (error) {
      await releaseSeats(eventId, orderRef);
      logger.error({ err: error }, "Razorpay order creation failed");
      throw errors.badGateway("The payment provider is unavailable. Please try again.", undefined, "PAYMENT_PROVIDER_ERROR");
    }

    const order = await Order.create({
      orderRef,
      razorpayOrderId: razorpayOrder.id,
      buyerBstId: user.bstId,
      buyerWalletAddress: user.walletAddress,
      eventId,
      seats: held.map((seat) => ({ seatId: seat.seatId, pricePaise: toPaise(seat.price), resellable: seat.resellable })),
      amountPaise,
      holdExpiresAt,
    });
    return order.toObject();
  }

  /** Records a verified payment on the order. Safe to call repeatedly with the same payment. */
  async function recordPayment(order, paymentId) {
    if (order.paymentId) {
      if (order.paymentId !== paymentId) {
        throw errors.conflict("This order was paid with a different payment", undefined, "PAYMENT_MISMATCH");
      }
      return;
    }
    const check = await payments.assertCaptured({ paymentId, orderId: order.razorpayOrderId, amountPaise: order.amountPaise });
    if (!check.ok) throw errors.badRequest(`Payment could not be verified: ${check.reason}`, undefined, "PAYMENT_INVALID");
    await Order.updateOne({ _id: order._id, paymentId: null }, { $set: { paymentId, status: "paid" } });
  }

  async function refundSeats(order, seats) {
    const amountPaise = seats.reduce((sum, seat) => sum + seat.pricePaise, 0);
    try {
      const refund = await payments.refund({ paymentId: order.paymentId, amountPaise, notes: { orderRef: order.orderRef } });
      order.refund = { id: refund.id, amountPaise: (order.refund?.amountPaise || 0) + amountPaise };
    } catch (error) {
      // Recorded on the order for manual follow-up; the seats are already marked refunded.
      logger.error({ err: error, orderRef: order.orderRef }, "refund failed");
      order.lastError = `refund of ${amountPaise} paise failed: ${error.message}`;
    }
  }

  async function mintSeat(order, seat) {
    const owned = await Seat.findOneAndUpdate(
      { eventId: order.eventId, seatId: seat.seatId, orderRef: order.orderRef, status: { $in: ["held", "sold"] } },
      { $set: { status: "sold", holdExpiresAt: null } },
      { new: true }
    );
    if (!owned) return "seat hold expired before payment";

    if (!seat.tokenId) {
      seat.tokenId = await nextSequence("tokenId");
      await order.save(); // persisted before the transaction so a retry reuses the same id
    }

    try {
      const { txHash } = await chain.mint({
        to: order.buyerWalletAddress,
        tokenId: seat.tokenId,
        eventId: order.eventId,
        seat: seat.seatId,
        faceValuePaise: seat.pricePaise,
        resellable: seat.resellable,
      });
      seat.txHash = txHash || seat.txHash;
    } catch (error) {
      const name = revertName(error);
      if (!PERMANENT_MINT_ERRORS.has(name)) throw error;
      if (name === "WalletLimitReached") {
        await Seat.updateOne(
          { eventId: order.eventId, seatId: seat.seatId, orderRef: order.orderRef },
          { $set: { status: "available", orderRef: null } }
        );
      }
      return `rejected on-chain: ${name}`;
    }

    await Ticket.updateOne(
      { tokenId: seat.tokenId },
      {
        $setOnInsert: {
          tokenId: seat.tokenId,
          eventId: order.eventId,
          seat: seat.seatId,
          ownerBstId: order.buyerBstId,
          ownerWalletAddress: order.buyerWalletAddress,
          faceValuePaise: seat.pricePaise,
          resellable: seat.resellable,
          orderRef: order.orderRef,
          mintTxHash: seat.txHash,
        },
      },
      { upsert: true }
    );
    seat.status = "minted";
    await order.save();
    return null;
  }

  /** Mints every pending seat of a paid order. Returns the order's latest state. */
  async function fulfil(orderId) {
    const now = new Date();
    const order = await Order.findOneAndUpdate(
      {
        _id: orderId,
        paymentId: { $ne: null },
        status: { $in: ["paid", "failed", "fulfilling"] },
        $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
      },
      { $set: { status: "fulfilling", lockedUntil: new Date(now.getTime() + FULFILMENT_LOCK_MS) } },
      { new: true }
    );
    if (!order) return Order.findById(orderId).lean();

    try {
      const refunds = [];
      for (const seat of order.seats) {
        if (seat.status !== "pending") continue;
        const failure = await mintSeat(order, seat);
        if (failure) {
          seat.status = "refunded";
          seat.failureReason = failure;
          refunds.push(seat);
        }
      }
      if (refunds.length) await refundSeats(order, refunds);
      order.status = order.seats.every((seat) => seat.status === "refunded") ? "refunded" : "fulfilled";
      order.lastError = order.lastError?.startsWith("refund") ? order.lastError : null;
    } catch (error) {
      logger.error({ err: error, orderRef: order.orderRef }, "order fulfilment failed; will retry");
      order.status = "failed";
      order.lastError = error.shortMessage || error.message;
    }
    order.lockedUntil = null;
    await order.save();
    return order.toObject();
  }

  async function confirm({ user, razorpayOrderId, paymentId, signature }) {
    const order = await Order.findOne({ razorpayOrderId });
    if (!order || (user && order.buyerBstId !== user.bstId)) throw errors.notFound("Order not found");
    if (!payments.verifyCheckoutSignature({ orderId: razorpayOrderId, paymentId, signature })) {
      throw errors.badRequest("Payment signature is invalid", undefined, "PAYMENT_INVALID");
    }
    await recordPayment(order, paymentId);
    return fulfil(order._id);
  }

  /** Webhook path: Razorpay already proved the payment with the webhook signature. */
  async function handleCapturedPayment({ razorpayOrderId, paymentId }) {
    const order = await Order.findOne({ razorpayOrderId });
    if (!order) return null;
    await recordPayment(order, paymentId);
    return fulfil(order._id);
  }

  return { createOrder, confirm, fulfil, handleCapturedPayment };
}

module.exports = { createOrderService };
