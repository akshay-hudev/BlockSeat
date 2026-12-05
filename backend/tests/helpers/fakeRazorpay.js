// Fake Razorpay SDK client. The real services/payments.js runs on top of it, so signature
// checks and amount checks in tests are the production code paths.
function createFakeRazorpay() {
  const orders = new Map();
  const payments = new Map();
  const refunds = [];
  let counter = 0;
  const next = (prefix) => `${prefix}_${String(++counter).padStart(12, "0")}`;

  return {
    orders: {
      create: async ({ amount, currency, receipt, notes }) => {
        if (orders.failNext) {
          orders.failNext = false;
          throw new Error("razorpay down");
        }
        const order = { id: next("order"), amount, currency, receipt, notes, status: "created" };
        orders.set(order.id, order);
        return order;
      },
      fetchPayments: async (orderId) => ({ items: [...payments.values()].filter((p) => p.order_id === orderId) }),
    },
    payments: {
      fetch: async (id) => {
        const payment = payments.get(id);
        if (!payment) throw new Error("payment not found");
        return payment;
      },
      capture: async (id) => {
        payments.get(id).status = "captured";
      },
      refund: async (paymentId, { amount }) => {
        const refund = { id: next("rfnd"), paymentId, amount };
        refunds.push(refund);
        return refund;
      },
    },
    /** Simulates the customer completing Razorpay Checkout. */
    pay(orderId, overrides = {}) {
      const order = orders.get(orderId);
      const payment = { id: next("pay"), order_id: orderId, amount: order.amount, currency: "INR", status: "captured", ...overrides };
      payments.set(payment.id, payment);
      return payment.id;
    },
    orderStore: orders,
    refunds,
  };
}

module.exports = { createFakeRazorpay };
