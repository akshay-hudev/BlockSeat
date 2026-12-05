// Opens Razorpay Checkout (test mode) and resolves with the signed result that the API verifies.
const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";
let loader;

function loadCheckout() {
  if (window.Razorpay) return Promise.resolve();
  loader ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = resolve;
    script.onerror = () => {
      loader = undefined;
      reject(new Error("Could not load Razorpay Checkout. Check your connection or ad blocker."));
    };
    document.body.appendChild(script);
  });
  return loader;
}

export async function payWithRazorpay({ keyId, orderId, amountPaise, description }) {
  await loadCheckout();
  return new Promise((resolve, reject) => {
    // A failed attempt (declined card, wrong OTP) fires payment.failed but leaves Checkout open so
    // the buyer can retry with another method. Only closing the modal ends the purchase; rejecting
    // on the first failure would drop a successful retry on the floor.
    let lastFailure = null;
    const checkout = new window.Razorpay({
      key: keyId,
      order_id: orderId,
      amount: amountPaise,
      currency: "INR",
      name: "BlockSeat",
      description,
      theme: { color: "#a3112a" },
      handler: resolve,
      modal: {
        ondismiss: () =>
          reject(lastFailure ? new Error(lastFailure) : Object.assign(new Error("Payment cancelled"), { cancelled: true })),
      },
    });
    checkout.on("payment.failed", (response) => {
      lastFailure = response.error?.description || "Payment failed";
    });
    checkout.open();
  });
}
