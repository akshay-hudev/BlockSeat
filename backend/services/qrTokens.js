// Rotating entry QR codes. The server signs a short-lived token for the ticket's current owner
// and QR version; the browser only displays it. Nothing in the token lets the holder mint
// future codes, and resale bumps the version so the previous owner's codes stop working.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const AUDIENCE = "blockseat-gate";
const CLOCK_TOLERANCE_SECONDS = 5;

function createQrTokenService({ secret, ttlSeconds }) {
  return {
    ttlSeconds,
    issue(ticket) {
      const token = jwt.sign({ v: ticket.qrVersion, own: ticket.ownerBstId }, secret, {
        algorithm: "HS256",
        subject: String(ticket.tokenId),
        audience: AUDIENCE,
        expiresIn: ttlSeconds,
        jwtid: crypto.randomUUID(),
      });
      return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(), ttlSeconds };
    },
    /** Returns { tokenId, version, ownerBstId } or throws a jsonwebtoken error. */
    verify(token) {
      const claims = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        audience: AUDIENCE,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
      return { tokenId: Number(claims.sub), version: claims.v, ownerBstId: claims.own };
    },
  };
}

module.exports = { createQrTokenService };
