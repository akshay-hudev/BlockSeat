const { z } = require("zod");
const { ROLES } = require("../models/User");

const roleChangeSchema = z.object({
  bstId: z.string().regex(/^BST-\d{4}-\d{5}$/),
  role: z.enum(ROLES),
  grant: z.boolean(),
});

module.exports = { roleChangeSchema };
