// Public event discovery and seat maps, plus the organizer's resale-policy control.
const express = require("express");
const Event = require("../models/Event");
const Seat = require("../models/Seat");
const errors = require("../lib/errors");
const validate = require("../middleware/validate");
const { eventIdParamSchema, resalePolicySchema } = require("../schemas/eventSchema");

const publicEvent = (event, stats) => ({
  eventId: event.eventId,
  name: event.name,
  date: event.date,
  venue: event.venue,
  totalSeats: event.totalSeats,
  onSale: event.chain?.status === "created" && new Date(event.date) > new Date(),
  resale: { capBps: event.resaleCapBps, open: event.resaleOpen },
  maxPerWallet: event.maxPerWallet,
  ...(stats && {
    availableSeats: stats.available,
    minPrice: stats.minPrice,
    maxPrice: stats.maxPrice,
  }),
});

module.exports = ({ auth, events }) => {
  const router = express.Router();

  router.get("/", async (req, res) => {
    const list = await Event.find({}).sort({ date: 1 }).lean();
    const now = new Date();
    const stats = await Seat.aggregate([
      { $match: { eventId: { $in: list.map((e) => e.eventId) } } },
      {
        $group: {
          _id: "$eventId",
          minPrice: { $min: "$price" },
          maxPrice: { $max: "$price" },
          available: {
            $sum: {
              $cond: [
                { $or: [{ $eq: ["$status", "available"] }, { $and: [{ $eq: ["$status", "held"] }, { $lte: ["$holdExpiresAt", now] }] }] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);
    const byId = new Map(stats.map((s) => [s._id, s]));
    res.json({ events: list.map((event) => publicEvent(event, byId.get(event.eventId) || { available: 0, minPrice: 0, maxPrice: 0 })) });
  });

  router.get("/:eventId", validate(eventIdParamSchema, "params"), async (req, res) => {
    const event = await Event.findOne({ eventId: req.valid.params.eventId }).lean();
    if (!event) throw errors.notFound("Event not found");
    const now = new Date();
    const seats = await Seat.find({ eventId: event.eventId }).sort({ section: 1, row: 1 }).lean();
    res.json({
      event: publicEvent(event),
      seats: seats.map((seat) => ({
        seatId: seat.seatId,
        row: seat.row,
        section: seat.section,
        category: seat.category,
        price: seat.price,
        resellable: seat.resellable,
        available: seat.status === "available" || (seat.status === "held" && seat.holdExpiresAt <= now),
      })),
    });
  });

  router.patch(
    "/:eventId/resale-policy",
    auth.requireAuth,
    validate(eventIdParamSchema, "params"),
    validate(resalePolicySchema),
    async (req, res) => {
      const { eventId } = req.valid.params;
      const event = await Event.findOne({ eventId }).lean();
      if (!event) throw errors.notFound("Event not found");
      const isOrganizer = req.user.roles.includes("organizer") && event.organizerBstIds.includes(req.user.bstId);
      if (!isOrganizer && !req.user.roles.includes("admin")) {
        throw errors.forbidden("Only this event's organizer can change its resale policy");
      }
      const updated = await events.updateResalePolicy(eventId, req.valid.body);
      req.log.info({ eventId, ...req.valid.body, by: req.user.bstId }, "resale policy updated");
      res.json({ event: publicEvent(updated) });
    }
  );

  return router;
};
