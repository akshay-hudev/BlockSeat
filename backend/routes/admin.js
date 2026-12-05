// Admin: schedule events (database + on-chain) and grant staff roles.
const express = require("express");
const User = require("../models/User");
const Order = require("../models/Order");
const errors = require("../lib/errors");
const validate = require("../middleware/validate");
const { createEventSchema } = require("../schemas/eventSchema");
const { roleChangeSchema } = require("../schemas/adminSchema");

module.exports = ({ auth, events }) => {
  const router = express.Router();
  router.use(auth.requireAuth, auth.requireRole("admin"));

  router.post("/events", validate(createEventSchema), async (req, res) => {
    if (req.valid.body.date <= new Date()) throw errors.badRequest("Event date must be in the future", undefined, "VALIDATION_FAILED");
    const event = await events.createEvent(req.valid.body);
    req.log.info({ eventId: event.eventId, by: req.user.bstId }, "event created");
    res.status(201).json({ event: { eventId: event.eventId, name: event.name, date: event.date, chain: event.chain } });
  });

  router.post("/roles", validate(roleChangeSchema), async (req, res) => {
    const { bstId, role, grant } = req.valid.body;
    if (!grant && role === "admin" && bstId === req.user.bstId) {
      throw errors.badRequest("You cannot remove your own admin role", undefined, "VALIDATION_FAILED");
    }
    const user = await User.findOneAndUpdate(
      { bstId },
      grant ? { $addToSet: { roles: role } } : { $pull: { roles: role } },
      { new: true }
    ).lean();
    if (!user) throw errors.notFound("User not found");
    req.log.info({ bstId, role, grant, by: req.user.bstId }, "role changed");
    res.json({ user: { bstId: user.bstId, roles: user.roles } });
  });

  router.get("/staff", async (req, res) => {
    const staff = await User.find({ roles: { $exists: true, $ne: [] } }).select("bstId roles").lean();
    res.json({ staff: staff.map((u) => ({ bstId: u.bstId, roles: u.roles })) });
  });

  // Orders that need attention: paid but not minted, or a refund that failed.
  router.get("/orders/attention", async (req, res) => {
    const orders = await Order.find({ $or: [{ status: "failed" }, { lastError: /^refund/ }] })
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    res.json({
      orders: orders.map((o) => ({ orderId: o.razorpayOrderId, status: o.status, lastError: o.lastError, buyerBstId: o.buyerBstId })),
    });
  });

  return router;
};
