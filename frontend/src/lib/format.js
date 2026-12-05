const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inrPaise = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2 });

export const rupees = (value) => inr.format(value);
export const paise = (value) => inrPaise.format(value / 100);
export const capPercent = (bps) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
export const dateTime = (value) =>
  new Date(value).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const shortHash = (value) => (value ? `${value.slice(0, 8)}…${value.slice(-6)}` : "");
