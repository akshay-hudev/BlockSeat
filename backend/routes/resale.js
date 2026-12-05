// Capped resale marketplace and private offers.
const express = require("express");
const Listing = require("../models/Listing");
const User = require("../models/User");
const errors = require("../lib/errors");
const validate = require("../middleware/validate");
const requireQueuePass = require("../middleware/queuePass");
const { createListingSchema, listingIdParamSchema, listingsQuerySchema } = require("../schemas/resaleSchema");
const { checkoutResultSchema } = require("../schemas/orderSchema");

const publicListing = (listing) => ({
  id: listing._id,
  tokenId: listing.tokenId,
  eventId: listing.eventId,
  seat: listing.seat,
  pricePaise: listing.pricePaise,
  status: listing.status,
  sellerBstId: listing.sellerBstId,
  buyerBstId: listing.buyerBstId,
  private: Boolean(listing.buyerBstId),
  txHash: listing.txHash,
  createdAt: listing.createdAt,
});

module.exports = ({ auth, resale, payments, limiters }) => {
  const router = express.Router();

  router.get("/listings", validate(listingsQuerySchema, "query"), async (req, res) => {
    const now = new Date();
    const listings = await Listing.find({
      eventId: req.valid.query.eventId,
      active: true,
      buyerBstId: null,
      $or: [{ status: "listed" }, { status: "reserved", reservedUntil: { $lte: now } }],
    })
      .sort({ pricePaise: 1 })
      .lean();
    res.json({ listings: listings.map(publicListing) });
  });

  router.get("/listings/mine", auth.requireAuth, async (req, res) => {
    const [selling, offers] = await Promise.all([
      Listing.find({ sellerBstId: req.user.bstId }).sort({ createdAt: -1 }).limit(50).lean(),
      Listing.find({ buyerBstId: req.user.bstId, active: true }).sort({ createdAt: -1 }).lean(),
    ]);
    res.json({ selling: selling.map(publicListing), offers: offers.map(publicListing) });
  });

  router.post("/listings", auth.requireAuth, validate(createListingSchema), async (req, res) => {
    const listing = await resale.createListing({ user: req.user, ...req.valid.body });
    req.log.info({ listingId: listing._id, tokenId: listing.tokenId }, "listing created");
    res.status(201).json({ listing: publicListing(listing) });
  });

  router.delete("/listings/:listingId", auth.requireAuth, validate(listingIdParamSchema, "params"), async (req, res) => {
    const listing = await resale.cancelListing({ user: req.user, listingId: req.valid.params.listingId });
    res.json({ listing: publicListing(listing) });
  });

  router.post("/listings/:listingId/decline", auth.requireAuth, validate(listingIdParamSchema, "params"), async (req, res) => {
    const listing = await resale.declineOffer({ user: req.user, listingId: req.valid.params.listingId });
    res.json({ listing: publicListing(listing) });
  });

  router.post(
    "/listings/:listingId/order",
    auth.requireAuth,
    limiters.checkout,
    requireQueuePass,
    validate(listingIdParamSchema, "params"),
    async (req, res) => {
      const { listing, order } = await resale.reserve({ user: req.user, listingId: req.valid.params.listingId });
      res.status(201).json({
        listing: publicListing(listing),
        order: { orderId: order.id, amountPaise: order.amount, currency: "INR" },
        razorpayKeyId: payments.keyId,
      });
    }
  );

  router.post(
    "/listings/:listingId/confirm",
    auth.requireAuth,
    limiters.checkout,
    validate(listingIdParamSchema, "params"),
    validate(checkoutResultSchema),
    async (req, res) => {
      const body = req.valid.body;
      const listing = await resale.confirm({
        user: req.user,
        listingId: req.valid.params.listingId,
        razorpayOrderId: body.razorpay_order_id,
        paymentId: body.razorpay_payment_id,
        signature: body.razorpay_signature,
      });
      res.json({ listing: publicListing(listing) });
    }
  );

  router.get("/users/:bstId", auth.requireAuth, async (req, res) => {
    const bstId = String(req.params.bstId);
    if (!/^BST-\d{4}-\d{5}$/.test(bstId)) throw errors.badRequest("Invalid BST ID", undefined, "VALIDATION_FAILED");
    const exists = await User.exists({ bstId });
    if (!exists) throw errors.notFound("No user with that BST ID", undefined, "BUYER_NOT_FOUND");
    res.json({ bstId, exists: true });
  });

  return router;
};
