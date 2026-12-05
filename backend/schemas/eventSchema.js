const { z } = require("zod");

const eventId = z.string().regex(/^[A-Za-z0-9-]{3,40}$/, "Event id may contain letters, digits and dashes");

const eventIdParamSchema = z.object({ eventId });

const resalePolicySchema = z.object({
  resaleCapBps: z.number().int().min(10_000, "Cap cannot be below face value (10000 bps)").max(20_000, "Cap cannot exceed 2x face value (20000 bps)"),
  resaleOpen: z.boolean(),
});

const createEventSchema = z.object({
  eventId,
  name: z.string().trim().min(3).max(120),
  date: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  venue: z.string().trim().min(3).max(120).optional(),
  resaleCapBps: resalePolicySchema.shape.resaleCapBps,
  resaleOpen: z.boolean().default(true),
  maxPerWallet: z.number().int().min(1).max(10).default(4),
  organizerBstIds: z.array(z.string().regex(/^BST-\d{4}-\d{5}$/)).max(10).optional(),
});

module.exports = { eventId, eventIdParamSchema, resalePolicySchema, createEventSchema };
