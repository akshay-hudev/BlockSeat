const { z } = require("zod");
const { eventId } = require("./eventSchema");

const tokenId = z.coerce.number().int().positive();

const createListingSchema = z.object({
  tokenId,
  price: z.number().int("Price must be in whole rupees").min(1).max(1_000_000),
  buyerBstId: z.string().regex(/^BST-\d{4}-\d{5}$/, "Must be a BST ID like BST-2026-00001").optional(),
});

const listingIdParamSchema = z.object({ listingId: z.string().regex(/^[a-f0-9]{24}$/, "Invalid listing id") });
const tokenIdParamSchema = z.object({ tokenId });
const listingsQuerySchema = z.object({ eventId });

module.exports = { createListingSchema, listingIdParamSchema, tokenIdParamSchema, listingsQuerySchema };
