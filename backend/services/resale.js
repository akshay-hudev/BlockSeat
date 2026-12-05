// Capped resale. Every rule the contract enforces is checked here first, so a request that would
// revert on-chain is rejected before any payment is taken:
//   - only the owner can list, and only a resellable, unused ticket
//   - the organizer must have resale open, and the price must be at or below the event's cap
//   - one active listing per ticket; one buyer at a time can hold a listing while paying
// On purchase the seller's EIP-712 authorization (signed at listing time with their custodial key)
// is submitted with the captured payment's reference, and the contract re-checks everything.
const { ethers } = require("ethers");
const Event = require("../models/Event");
const Ticket = require("../models/Ticket");
const User = require("../models/User");
const Listing = require("../models/Listing");
const errors = require("../lib/errors");
const { toPaise, capPaise } = require("../lib/money");
const { revertName } = require("./chain");
const { logger } = require("../config/logger");

const RESERVATION_MS = 10 * 60 * 1000;
const MAX_AUTHORIZATION_SECONDS = 7 * 24 * 60 * 60;
const PERMANENT_RESALE_ERRORS = new Set([
  "PriceAboveCap",
  "SeatNotResellable",
  "ResaleClosed",
  "TicketAlreadyUsed",
  "TicketNotFound",
  "WalletLimitReached",
  "AuthorizationExpired",
  "StaleAuthorization",
  "InvalidSellerSignature",
  "BuyerNotAuthorized",
]);

function createResaleService({ chain, payments, wallets }) {
  const capFor = (ticket, event) => capPaise(ticket.faceValuePaise, event.resaleCapBps);

  async function createListing({ user, tokenId, price, buyerBstId }) {
    const ticket = await Ticket.findOne({ tokenId }).lean();
    if (!ticket) throw errors.notFound("Ticket not found");
    if (ticket.ownerBstId !== user.bstId) throw errors.forbidden("You do not own this ticket", undefined, "NOT_TICKET_OWNER");
    if (ticket.isUsed) throw errors.conflict("This ticket has already been used", undefined, "TICKET_USED");
    if (!ticket.resellable) {
      throw errors.forbidden("This seat is non-transferable and cannot be resold", undefined, "SEAT_NOT_RESELLABLE");
    }

    const event = await Event.findOne({ eventId: ticket.eventId }).lean();
    if (!event.resaleOpen || event.date <= new Date()) {
      throw errors.conflict("Resale is closed for this event", undefined, "RESALE_CLOSED");
    }
    const pricePaise = toPaise(price);
    const cap = capFor(ticket, event);
    if (pricePaise > cap) {
      throw errors.unprocessable(
        `Price is above the organizer's resale cap of Rs ${(cap / 100).toFixed(2)}`,
        { capPaise: cap, resaleCapBps: event.resaleCapBps },
        "PRICE_ABOVE_CAP"
      );
    }

    let buyerAddress = ethers.ZeroAddress;
    if (buyerBstId) {
      if (buyerBstId === user.bstId) throw errors.badRequest("You cannot send a ticket to yourself");
      const buyer = await User.findOne({ bstId: buyerBstId }).lean();
      if (!buyer) throw errors.notFound("No user with that BST ID", undefined, "BUYER_NOT_FOUND");
      buyerAddress = buyer.walletAddress;
    }

    const onChain = await chain.getTicket(tokenId);
    if (onChain.used) throw errors.conflict("This ticket has already been used", undefined, "TICKET_USED");

    const deadline = Math.floor(Math.min(event.date.getTime() / 1000, Date.now() / 1000 + MAX_AUTHORIZATION_SECONDS));
    const authorization = {
      tokenId: String(tokenId),
      buyer: buyerAddress,
      price: String(pricePaise),
      nonce: String(onChain.nonce),
      deadline: String(deadline),
    };
    const seller = await User.findOne({ bstId: user.bstId }).select("+encryptedPrivateKey").lean();
    const signature = await wallets.signResaleAuthorization(seller.encryptedPrivateKey, chain.domain, authorization);

    try {
      const listing = await Listing.create({
        tokenId,
        eventId: ticket.eventId,
        seat: ticket.seat,
        sellerBstId: user.bstId,
        sellerWalletAddress: ticket.ownerWalletAddress,
        buyerBstId: buyerBstId || null,
        pricePaise,
        authorization: { ...authorization, signature },
      });
      return listing.toObject();
    } catch (error) {
      if (error.code === 11000) throw errors.conflict("This ticket is already listed", undefined, "ALREADY_LISTED");
      throw error;
    }
  }

  async function cancelListing({ user, listingId }) {
    const listing = await Listing.findOneAndUpdate(
      { _id: listingId, sellerBstId: user.bstId, active: true, status: "listed" },
      { $set: { status: "cancelled", active: false } },
      { new: true }
    ).lean();
    if (listing) return listing;
    const existing = await Listing.findById(listingId).lean();
    if (!existing || existing.sellerBstId !== user.bstId) throw errors.notFound("Listing not found");
    throw errors.conflict("A buyer is paying for this listing; it cannot be cancelled now", undefined, "LISTING_LOCKED");
  }

  async function declineOffer({ user, listingId }) {
    const listing = await Listing.findOneAndUpdate(
      { _id: listingId, buyerBstId: user.bstId, active: true, status: "listed" },
      { $set: { status: "cancelled", active: false, failureReason: "declined by buyer" } },
      { new: true }
    ).lean();
    if (!listing) throw errors.notFound("Offer not found");
    return listing;
  }

  async function reserve({ user, listingId }) {
    const now = new Date();
    const listing = await Listing.findOneAndUpdate(
      {
        _id: listingId,
        active: true,
        sellerBstId: { $ne: user.bstId },
        $and: [
          { $or: [{ buyerBstId: null }, { buyerBstId: user.bstId }] },
          { $or: [{ status: "listed" }, { status: "reserved", reservedUntil: { $lte: now } }] },
        ],
      },
      { $set: { status: "reserved", reservedBy: user.bstId, reservedUntil: new Date(now.getTime() + RESERVATION_MS), razorpayOrderId: null } },
      { new: true }
    ).lean();
    if (!listing) throw errors.conflict("This listing is not available", undefined, "LISTING_UNAVAILABLE");

    const release = () =>
      Listing.updateOne(
        { _id: listing._id, status: "reserved", reservedBy: user.bstId },
        { $set: { status: "listed", reservedBy: null, reservedUntil: null } }
      );

    try {
      const [event, ticket] = await Promise.all([
        Event.findOne({ eventId: listing.eventId }).lean(),
        Ticket.findOne({ tokenId: listing.tokenId }).lean(),
      ]);
      const stillValid =
        ticket &&
        !ticket.isUsed &&
        ticket.ownerBstId === listing.sellerBstId &&
        event.resaleOpen &&
        event.date > now &&
        listing.pricePaise <= capFor(ticket, event);
      if (!stillValid) {
        await Listing.updateOne(
          { _id: listing._id },
          { $set: { status: "cancelled", active: false, failureReason: "no longer valid under the current resale policy" } }
        );
        throw errors.conflict("This listing is no longer valid", undefined, "LISTING_UNAVAILABLE");
      }

      const held = await Ticket.countDocuments({ ownerBstId: user.bstId, eventId: listing.eventId, isUsed: false });
      if (held >= event.maxPerWallet) {
        throw errors.conflict(`You can hold at most ${event.maxPerWallet} tickets for this event`, undefined, "WALLET_LIMIT");
      }

      const order = await payments.createOrder({
        amountPaise: listing.pricePaise,
        receipt: `resale_${listing._id}`,
        notes: { kind: "resale", listingId: String(listing._id) },
      });
      await Listing.updateOne({ _id: listing._id, reservedBy: user.bstId }, { $set: { razorpayOrderId: order.id } });
      return { listing: { ...listing, razorpayOrderId: order.id }, order };
    } catch (error) {
      await release();
      throw error;
    }
  }

  async function refundPayment(paymentId, amountPaise, listingId) {
    try {
      return (await payments.refund({ paymentId, amountPaise, notes: { listingId: String(listingId) } })).id;
    } catch (error) {
      logger.error({ err: error, listingId }, "resale refund failed");
      return null;
    }
  }

  /** Executes a paid resale. Idempotent per payment. */
  async function settle({ listingId, razorpayOrderId, paymentId, buyerBstId }) {
    let listing = await Listing.findById(listingId).lean();
    if (!listing) throw errors.notFound("Listing not found");

    if (listing.status === "sold" && listing.paymentId === paymentId) return listing;
    if (listing.razorpayOrderId !== razorpayOrderId || !["reserved", "paid"].includes(listing.status)) {
      // The buyer paid for a reservation that has since lapsed and been taken over.
      const refundId = await refundPayment(paymentId, listing.pricePaise, listing._id);
      throw errors.conflict(
        refundId ? "This listing is no longer available; your payment has been refunded" : "This listing is no longer available",
        { refunded: Boolean(refundId) },
        "LISTING_UNAVAILABLE"
      );
    }

    // The payment matches the listing's current order, so it must come from the reserving buyer.
    if (buyerBstId && listing.reservedBy !== buyerBstId) throw errors.notFound("Listing not found");

    if (!listing.paymentId) {
      const check = await payments.assertCaptured({ paymentId, orderId: razorpayOrderId, amountPaise: listing.pricePaise });
      if (!check.ok) throw errors.badRequest(`Payment could not be verified: ${check.reason}`, undefined, "PAYMENT_INVALID");
      await Listing.updateOne(
        { _id: listing._id, razorpayOrderId, paymentId: null },
        { $set: { status: "paid", paymentId } }
      );
      listing = await Listing.findById(listingId).lean();
    }
    if (listing.paymentId !== paymentId) {
      // Another buyer took over the lapsed reservation between our checks, or paid first. This
      // payment is not attached to the listing, so it must not be kept.
      const refundId = await refundPayment(paymentId, listing.pricePaise, listing._id);
      throw errors.conflict(
        refundId ? "This listing is no longer available; your payment has been refunded" : "This listing is no longer available",
        { refunded: Boolean(refundId) },
        "LISTING_UNAVAILABLE"
      );
    }

    const buyer = await User.findOne({ bstId: listing.reservedBy }).lean();
    let txHash = null;
    try {
      ({ txHash } = await chain.resell({
        authorization: listing.authorization,
        to: buyer.walletAddress,
        paymentRef: chain.paymentRef(paymentId),
      }));
    } catch (error) {
      const name = revertName(error);
      if (name !== "PaymentRefAlreadyUsed") {
        if (!PERMANENT_RESALE_ERRORS.has(name)) {
          logger.error({ err: error, listingId }, "resale transaction failed; will retry");
          throw errors.badGateway(
            "Your payment is recorded but the blockchain is unavailable. The transfer will be retried.",
            undefined,
            "CHAIN_UNAVAILABLE"
          );
        }
        const refundId = await refundPayment(paymentId, listing.pricePaise, listing._id);
        await Listing.updateOne(
          { _id: listing._id },
          { $set: { status: "failed", active: false, failureReason: name, refundId } }
        );
        throw errors.conflict(`The contract rejected this resale (${name}); your payment has been refunded`, undefined, "RESALE_REJECTED");
      }
    }

    // Conditional on the seller still being the owner, so a repeated settle is a no-op.
    await Ticket.updateOne(
      { tokenId: listing.tokenId, ownerBstId: listing.sellerBstId },
      {
        $set: { ownerBstId: buyer.bstId, ownerWalletAddress: buyer.walletAddress },
        $inc: { qrVersion: 1, transferCount: 1 },
      }
    );
    return Listing.findOneAndUpdate(
      { _id: listing._id },
      { $set: { status: "sold", active: false, ...(txHash && { txHash }) } },
      { new: true }
    ).lean();
  }

  async function confirm({ user, listingId, razorpayOrderId, paymentId, signature }) {
    if (!payments.verifyCheckoutSignature({ orderId: razorpayOrderId, paymentId, signature })) {
      throw errors.badRequest("Payment signature is invalid", undefined, "PAYMENT_INVALID");
    }
    return settle({ listingId, razorpayOrderId, paymentId, buyerBstId: user.bstId });
  }

  async function handleCapturedPayment({ razorpayOrderId, paymentId }) {
    const listing = await Listing.findOne({ razorpayOrderId }).lean();
    if (!listing) return null;
    return settle({ listingId: listing._id, razorpayOrderId, paymentId });
  }

  return { createListing, cancelListing, declineOffer, reserve, confirm, settle, handleCapturedPayment, capFor };
}

module.exports = { createResaleService };
