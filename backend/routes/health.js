// Liveness (/health) answers without touching dependencies; readiness (/ready) checks MongoDB
// and the RPC endpoint so a load balancer only routes traffic to an instance that can serve it.
const express = require("express");
const mongoose = require("mongoose");

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

module.exports = ({ chain }) => {
  const router = express.Router();

  router.get("/health", (req, res) => res.json({ status: "ok" }));

  router.get("/ready", async (req, res) => {
    const checks = { database: "down", chain: "down" };
    if (mongoose.connection.readyState === 1) {
      try {
        await withTimeout(mongoose.connection.db.admin().ping(), 2000);
        checks.database = "up";
      } catch {
        /* reported as down */
      }
    }
    try {
      await withTimeout(chain.isReady(), 3000);
      checks.chain = "up";
    } catch {
      /* reported as down */
    }
    const ready = Object.values(checks).every((value) => value === "up");
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not_ready", checks });
  });

  return router;
};
