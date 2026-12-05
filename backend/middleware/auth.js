// Bearer-token authentication. Roles are read from the database on every request, so revoking
// a gate or admin role takes effect immediately rather than when the token expires.
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const errors = require("../lib/errors");

const ISSUER = "blockseat-api";
const AUDIENCE = "blockseat-app";

function createAuth({ jwtSecret, tokenTtl = "12h" }) {
  const issueToken = (user) =>
    jwt.sign({}, jwtSecret, { algorithm: "HS256", subject: user.bstId, issuer: ISSUER, audience: AUDIENCE, expiresIn: tokenTtl });

  const requireAuth = async (req, res, next) => {
    const header = req.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) throw errors.unauthenticated("Sign in to continue");

    let claims;
    try {
      claims = jwt.verify(token, jwtSecret, { algorithms: ["HS256"], issuer: ISSUER, audience: AUDIENCE });
    } catch {
      throw errors.unauthenticated("Your session has expired. Sign in again.");
    }

    const user = await User.findOne({ bstId: claims.sub }).lean();
    if (!user) throw errors.unauthenticated("Account not found");
    req.user = { bstId: user.bstId, walletAddress: user.walletAddress, roles: user.roles || [] };
    return next();
  };

  const requireRole = (...roles) => (req, res, next) => {
    if (!req.user || !roles.some((role) => req.user.roles.includes(role))) {
      throw errors.forbidden(`Requires the ${roles.join(" or ")} role`);
    }
    return next();
  };

  return { issueToken, requireAuth, requireRole };
}

module.exports = { createAuth };
