// Shared checkout flow: waiting room -> server order -> Razorpay -> server confirmation.
import { useState } from "react";
import api, { errorMessage } from "../services/api";
import { acquireCheckoutQueuePass } from "../services/queuePass";
import { payWithRazorpay } from "../services/razorpay";

export function usePurchase() {
  const [status, setStatus] = useState({ phase: "idle", message: "" });

  async function purchase({ createPath, createBody, confirmPath, describe }) {
    try {
      setStatus({ phase: "queue", message: "Joining the waiting room…" });
      const queuePass = await acquireCheckoutQueuePass({ onStatus: (message) => setStatus({ phase: "queue", message }) });

      setStatus({ phase: "order", message: "Reserving…" });
      const { data } = await api.post(createPath, createBody, { headers: { "X-BlockSeat-Queue-Pass": queuePass } });
      const order = data.order;

      setStatus({ phase: "pay", message: "Complete the payment in the Razorpay window (test mode)." });
      const result = await payWithRazorpay({
        keyId: data.razorpayKeyId,
        orderId: order.orderId,
        amountPaise: order.amountPaise,
        description: describe(data),
      });

      setStatus({ phase: "confirm", message: "Payment received. Recording your ticket on-chain…" });
      const confirmed = await api.post(confirmPath(data), result);
      setStatus({ phase: "done", message: "", result: confirmed.data });
      return confirmed.data;
    } catch (error) {
      setStatus({ phase: "error", message: error.cancelled ? "Payment cancelled. Your seats are held for a few minutes." : errorMessage(error) });
      return null;
    }
  }

  const busy = ["queue", "order", "pay", "confirm"].includes(status.phase);
  return { status, busy, purchase, reset: () => setStatus({ phase: "idle", message: "" }) };
}
