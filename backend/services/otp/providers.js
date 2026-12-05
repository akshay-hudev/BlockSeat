// OTP delivery providers. `console` logs the code and is refused in production by config
// validation. `demo` returns the code to the browser and the UI shows a permanent demo banner;
// it exists so a portfolio deployment can run without a paid SMS account, and it does NOT prove
// phone ownership. `twilio` sends a real SMS through Twilio's Messages API.
const { logger } = require("../../config/logger");

const maskPhone = (phone) => `${phone.slice(0, 2)}******${phone.slice(-2)}`;

function consoleProvider() {
  return {
    name: "console",
    revealsCode: false,
    async send(phone, code) {
      logger.info({ phone: maskPhone(phone), devOtpCode: code }, "OTP (console provider, development only)");
    },
  };
}

function demoProvider() {
  return {
    name: "demo",
    revealsCode: true,
    async send() {
      // Nothing is delivered; the route returns the code in the response body.
    },
  };
}

function twilioProvider({ accountSid, authToken, fromNumber }, fetchImpl = globalThis.fetch) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const authHeader = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`;
  return {
    name: "twilio",
    revealsCode: false,
    async send(phone, code) {
      const body = new URLSearchParams({
        To: `+91${phone}`,
        From: fromNumber,
        Body: `${code} is your BlockSeat login code. It expires in 5 minutes. Do not share it.`,
      });
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { Authorization: authHeader, "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        throw new Error(`Twilio responded with HTTP ${response.status}`);
      }
    },
  };
}

function createOtpProvider(otpConfig) {
  switch (otpConfig.provider) {
    case "console":
      return consoleProvider();
    case "demo":
      return demoProvider();
    case "twilio":
      return twilioProvider(otpConfig.twilio);
    default:
      throw new Error(`unknown OTP provider ${otpConfig.provider}`);
  }
}

module.exports = { createOtpProvider, consoleProvider, demoProvider, twilioProvider, maskPhone };
