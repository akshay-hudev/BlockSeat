const { z } = require("zod");

const admitSchema = z.object({
  qrToken: z.string().min(20).max(1024),
});

module.exports = { admitSchema };
