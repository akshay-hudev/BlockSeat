// Prices are whole rupees in the API and UI, and integer paise everywhere money is stored,
// sent to Razorpay or written on-chain.
const toPaise = (rupees) => Math.round(Number(rupees) * 100);
const BPS_DENOMINATOR = 10_000;
const capPaise = (faceValuePaise, resaleCapBps) => Math.floor((faceValuePaise * resaleCapBps) / BPS_DENOMINATOR);

module.exports = { toPaise, capPaise, BPS_DENOMINATOR };
