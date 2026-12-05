// Gate scanning: verify the rotating QR token, cross-check ownership on-chain, burn on entry.
const express = require("express");
const Ticket = require("../models/Ticket");
const Event = require("../models/Event");
const Listing = require("../models/Listing");
const errors = require("../lib/errors");
const validate = require("../middleware/validate");
const { admitSchema } = require("../schemas/gateSchema");

const STALE_ADMISSION_MS = 2 * 60 * 1000;

module.exports = ({ auth, chain, qrTokens, limiters }) => {
  const router = express.Router();

  router.post("/admit", auth.requireAuth, auth.requireRole("gate"), limiters.gate, validate(admitSchema), async (req, res) => {
    let claims;
    try {
      claims = qrTokens.verify(req.valid.body.qrToken);
    } catch (error) {
      if (error.name === "TokenExpiredError") {
        throw errors.badRequest("QR code has expired. Ask the holder to refresh it.", undefined, "QR_EXPIRED");
      }
      throw errors.badRequest("QR code is not a valid BlockSeat ticket", undefined, "QR_INVALID");
    }

    const ticket = await Ticket.findOne({ tokenId: claims.tokenId }).lean();
    if (!ticket) throw errors.badRequest("QR code is not a valid BlockSeat ticket", undefined, "QR_INVALID");
    if (ticket.isUsed) {
      throw errors.conflict("Ticket was already used", { admittedAt: ticket.admission?.admittedAt }, "TICKET_USED");
    }
    if (claims.version !== ticket.qrVersion || claims.ownerBstId !== ticket.ownerBstId) {
      throw errors.badRequest("QR code belongs to a previous owner of this ticket", undefined, "QR_STALE");
    }

    const onChainOwner = await chain.ownerOf(ticket.tokenId);
    if (!onChainOwner || onChainOwner.toLowerCase() !== ticket.ownerWalletAddress.toLowerCase()) {
      throw errors.conflict("On-chain owner does not match this ticket's holder", undefined, "OWNER_MISMATCH");
    }

    // Claim the admission atomically so two scanners cannot admit the same ticket at once.
    const now = new Date();
    const claimed = await Ticket.findOneAndUpdate(
      {
        tokenId: ticket.tokenId,
        isUsed: false,
        $or: [{ "admission.state": "none" }, { "admission.state": "pending", "admission.startedAt": { $lte: new Date(now - STALE_ADMISSION_MS) } }],
      },
      { $set: { "admission.state": "pending", "admission.startedAt": now } },
      { new: true }
    ).lean();
    if (!claimed) throw errors.conflict("This ticket is being admitted at another gate", undefined, "ADMISSION_IN_PROGRESS");

    let txHash;
    try {
      ({ txHash } = await chain.admitAndBurn(ticket.tokenId));
    } catch (error) {
      await Ticket.updateOne({ tokenId: ticket.tokenId }, { $set: { "admission.state": "none", "admission.startedAt": null } });
      req.log.error({ err: error, tokenId: ticket.tokenId }, "burn on entry failed");
      throw errors.badGateway("Could not record entry on-chain. Please scan again.", undefined, "CHAIN_UNAVAILABLE");
    }

    await Ticket.updateOne(
      { tokenId: ticket.tokenId },
      {
        $set: {
          isUsed: true,
          "admission.state": "done",
          "admission.admittedAt": new Date(),
          "admission.admittedBy": req.user.bstId,
          "admission.txHash": txHash,
        },
      }
    );
    // A used ticket can no longer be sold; withdraw any open listing for it.
    await Listing.updateMany(
      { tokenId: ticket.tokenId, active: true, status: "listed" },
      { $set: { status: "cancelled", active: false, failureReason: "ticket used at the gate" } }
    );
    const event = await Event.findOne({ eventId: ticket.eventId }).select("name").lean();
    req.log.info({ tokenId: ticket.tokenId, gate: req.user.bstId }, "ticket admitted");
    res.json({ status: "ADMITTED", tokenId: ticket.tokenId, seat: ticket.seat, eventName: event?.name ?? ticket.eventId, txHash });
  });

  return router;
};
