// Event creation and resale policy. The database and the contract are updated in an order that
// is safe to retry: the event is stored as "pending" first, then created on-chain (an idempotent
// call), then marked "created". Tickets go on sale only once the chain side exists.
const Event = require("../models/Event");
const Seat = require("../models/Seat");
const errors = require("../lib/errors");
const { STADIUM_VENUE, buildStadiumSeats } = require("../utils/stadiumLayout");

function createEventService({ chain }) {
  async function createEvent(input) {
    let event = await Event.findOne({ eventId: input.eventId });
    if (event?.chain?.status === "created") {
      throw errors.conflict("An event with this id already exists", undefined, "EVENT_EXISTS");
    }
    if (!event) {
      const seats = buildStadiumSeats(input.eventId);
      event = await Event.create({
        eventId: input.eventId,
        name: input.name,
        date: input.date,
        venue: input.venue || STADIUM_VENUE,
        totalSeats: seats.length,
        resaleCapBps: input.resaleCapBps,
        resaleOpen: input.resaleOpen,
        maxPerWallet: input.maxPerWallet,
        organizerBstIds: input.organizerBstIds || [],
        chain: { status: "pending", eventKey: chain.eventKey(input.eventId) },
      });
      await Seat.insertMany(seats, { ordered: false }).catch((error) => {
        if (error.code !== 11000) throw error; // seats from an earlier partial attempt
      });
    }

    // The backend operator is registered as the on-chain organizer and relays policy changes made
    // by organizer accounts in the app. An organizer with their own wallet could be registered
    // instead and manage the policy directly on-chain.
    const { txHash } = await chain.createEvent({
      eventId: event.eventId,
      organizer: chain.operatorAddress,
      resaleCapBps: event.resaleCapBps,
      maxPerWallet: event.maxPerWallet,
      resaleOpen: event.resaleOpen,
    });
    event.chain.status = "created";
    if (txHash) event.chain.txHash = txHash;
    await event.save();
    return event.toObject();
  }

  async function updateResalePolicy(eventId, { resaleCapBps, resaleOpen }) {
    const event = await Event.findOne({ eventId });
    if (!event) throw errors.notFound("Event not found");
    if (event.chain.status !== "created") throw errors.conflict("Event is not on-chain yet", undefined, "EVENT_NOT_ON_CHAIN");

    await chain.setResalePolicy({ eventId, resaleCapBps, resaleOpen });
    event.resaleCapBps = resaleCapBps;
    event.resaleOpen = resaleOpen;
    await event.save();
    return event.toObject();
  }

  return { createEvent, updateResalePolicy };
}

module.exports = { createEventService };
