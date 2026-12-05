// The ticket wallet, rotating entry QR tokens, and public ownership verification.
const express = require("express");
const Ticket = require("../models/Ticket");
const Event = require("../models/Event");
const Listing = require("../models/Listing");
const errors = require("../lib/errors");
const { capPaise } = require("../lib/money");
const validate = require("../middleware/validate");
const { tokenIdParamSchema } = require("../schemas/resaleSchema");

module.exports = ({ auth, chain, qrTokens, limiters }) => {
  const router = express.Router();

  router.get("/", auth.requireAuth, async (req, res) => {
    const tickets = await Ticket.find({ ownerBstId: req.user.bstId }).sort({ createdAt: -1 }).lean();
    const eventIds = [...new Set(tickets.map((t) => t.eventId))];
    const [events, listings] = await Promise.all([
      Event.find({ eventId: { $in: eventIds } }).lean(),
      Listing.find({ tokenId: { $in: tickets.map((t) => t.tokenId) }, active: true }).lean(),
    ]);
    const eventById = new Map(events.map((e) => [e.eventId, e]));
    const listingByToken = new Map(listings.map((l) => [l.tokenId, l]));

    res.json({
      tickets: tickets.map((ticket) => {
        const event = eventById.get(ticket.eventId);
        const listing = listingByToken.get(ticket.tokenId);
        return {
          tokenId: ticket.tokenId,
          eventId: ticket.eventId,
          eventName: event?.name ?? ticket.eventId,
          eventDate: event?.date ?? null,
          venue: event?.venue ?? null,
          seat: ticket.seat,
          faceValuePaise: ticket.faceValuePaise,
          resellable: ticket.resellable,
          isUsed: ticket.isUsed,
          admittedAt: ticket.admission?.admittedAt ?? null,
          transferCount: ticket.transferCount,
          mintTxHash: ticket.mintTxHash ?? null,
          resale: event
            ? { open: event.resaleOpen, capBps: event.resaleCapBps, maxPricePaise: capPaise(ticket.faceValuePaise, event.resaleCapBps) }
            : null,
          activeListing: listing
            ? { id: listing._id, pricePaise: listing.pricePaise, status: listing.status, buyerBstId: listing.buyerBstId }
            : null,
        };
      }),
    });
  });

  router.post("/:tokenId/qr", auth.requireAuth, limiters.qr, validate(tokenIdParamSchema, "params"), async (req, res) => {
    const ticket = await Ticket.findOne({ tokenId: req.valid.params.tokenId }).lean();
    if (!ticket || ticket.ownerBstId !== req.user.bstId) throw errors.notFound("Ticket not found");
    if (ticket.isUsed) throw errors.conflict("This ticket has already been used", undefined, "TICKET_USED");
    res.set("Cache-Control", "no-store").json(qrTokens.issue(ticket));
  });

  // Anyone can check who holds a ticket on-chain; the response shows wallet addresses, which are
  // public on the chain anyway, and never BST IDs or phone numbers.
  router.get("/:tokenId/verify", limiters.publicLookup, validate(tokenIdParamSchema, "params"), async (req, res) => {
    const ticket = await Ticket.findOne({ tokenId: req.valid.params.tokenId }).lean();
    if (!ticket) throw errors.notFound("Ticket not found");
    const event = await Event.findOne({ eventId: ticket.eventId }).select("name date venue").lean();
    const onChainOwner = ticket.isUsed ? null : await chain.ownerOf(ticket.tokenId);
    res.json({
      tokenId: ticket.tokenId,
      eventId: ticket.eventId,
      eventName: event?.name ?? ticket.eventId,
      seat: ticket.seat,
      status: ticket.isUsed ? "used" : "valid",
      resellable: ticket.resellable,
      transferCount: ticket.transferCount,
      recordedOwner: ticket.ownerWalletAddress,
      onChainOwner,
      ownerMatches: ticket.isUsed ? null : Boolean(onChainOwner) && onChainOwner.toLowerCase() === ticket.ownerWalletAddress.toLowerCase(),
    });
  });

  return router;
};
