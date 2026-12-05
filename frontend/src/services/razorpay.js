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
    const checkout = new window.Razorpay({
      key: keyId,
      order_id: orderId,
      amount: amountPaise,
      currency: "INR",
      name: "BlockSeat",
      description,
      theme: { color: "#a3112a" },
      handler: resolve,
      modal: { ondismiss: () => reject(Object.assign(new Error("Payment cancelled"), { cancelled: true })) },
    });
    checkout.on("payment.failed", (response) => reject(new Error(response.error?.description || "Payment failed")));
    checkout.open();
  });
}
