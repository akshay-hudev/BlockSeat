// In-memory stand-in for services/chain.js. It mirrors the contract's rules closely enough to
// verify that the backend sends correct, correctly signed calls, including a real EIP-712
// signature check against the seller's custodial wallet.
const { ethers } = require("ethers");
const { RESALE_AUTHORIZATION_TYPES } = require("../../services/wallets");

const revert = (name) => Object.assign(new Error(`reverted: ${name}`), { code: "CALL_EXCEPTION", revert: { name } });
const fakeHash = () => ethers.hexlify(ethers.randomBytes(32));

function createFakeChain() {
  const domain = { name: "BlockSeatTicket", version: "1", chainId: 31337, verifyingContract: `0x${"1".repeat(40)}` };
  const state = { events: new Map(), tickets: new Map(), seats: new Map(), refs: new Set(), calls: [], failures: [], ready: true };

  const maybeFail = (op) => {
    const index = state.failures.findIndex((f) => f.op === op);
    if (index >= 0) {
      const [failure] = state.failures.splice(index, 1);
      throw failure.error;
    }
  };
  const record = (op, args) => state.calls.push({ op, args });

  return {
    state,
    domain,
    operatorAddress: ethers.Wallet.createRandom().address,
    eventKey: (eventId) => ethers.id(eventId),
    paymentRef: (paymentId) => ethers.id(`razorpay:${paymentId}`),
    failNext(op, error) {
      state.failures.push({ op, error });
    },
    callsTo: (op) => state.calls.filter((c) => c.op === op),

    async isReady() {
      if (!state.ready) throw new Error("rpc down");
      return true;
    },

    async createEvent(args) {
      record("createEvent", args);
      if (state.events.has(args.eventId)) return { alreadyApplied: true, txHash: null };
      state.events.set(args.eventId, { ...args });
      return { alreadyApplied: false, txHash: fakeHash() };
    },

    async setResalePolicy(args) {
      record("setResalePolicy", args);
      Object.assign(state.events.get(args.eventId), args);
      return { alreadyApplied: false, txHash: fakeHash() };
    },

    async mint(args) {
      record("mint", args);
      maybeFail("mint");
      const seatKey = `${args.eventId}/${args.seat}`;
      if (state.seats.get(seatKey) === args.tokenId) return { alreadyApplied: true, txHash: null };
      if (state.tickets.has(args.tokenId)) throw revert("TokenAlreadyIssued");
      if (state.seats.has(seatKey)) throw revert("SeatAlreadyIssued");
      state.seats.set(seatKey, args.tokenId);
      state.tickets.set(args.tokenId, { ...args, owner: args.to, nonce: 0, used: false });
      return { alreadyApplied: false, txHash: fakeHash() };
    },

    async resell({ authorization, to, paymentRef }) {
      record("resell", { authorization, to, paymentRef });
      maybeFail("resell");
      if (state.refs.has(paymentRef)) return { alreadyApplied: true, txHash: null };
      const { signature, ...auth } = authorization;
      const tokenId = Number(auth.tokenId);
      const ticket = state.tickets.get(tokenId);
      if (!ticket || ticket.used) throw revert(ticket ? "TicketAlreadyUsed" : "TicketNotFound");
      if (!ticket.resellable) throw revert("SeatNotResellable");
      const event = state.events.get(ticket.eventId);
      if (!event.resaleOpen) throw revert("ResaleClosed");
      if (BigInt(auth.price) > (BigInt(ticket.faceValuePaise) * BigInt(event.resaleCapBps)) / 10000n) throw revert("PriceAboveCap");
      if (Number(auth.nonce) !== ticket.nonce) throw revert("StaleAuthorization");
      if (auth.buyer !== ethers.ZeroAddress && auth.buyer !== to) throw revert("BuyerNotAuthorized");
      const signer = ethers.verifyTypedData(domain, RESALE_AUTHORIZATION_TYPES, auth, signature);
      if (signer !== ticket.owner) throw revert("InvalidSellerSignature");
      state.refs.add(paymentRef);
      ticket.owner = to;
      ticket.nonce += 1;
      return { alreadyApplied: false, txHash: fakeHash() };
    },

    async admitAndBurn(tokenId) {
      record("admitAndBurn", { tokenId });
      maybeFail("admitAndBurn");
      const ticket = state.tickets.get(tokenId);
      if (!ticket) throw revert("TicketNotFound");
      if (ticket.used) return { alreadyApplied: true, txHash: null };
      ticket.used = true;
      return { alreadyApplied: false, txHash: fakeHash() };
    },

    async getTicket(tokenId) {
      const t = state.tickets.get(Number(tokenId));
      return t ? { issued: true, used: t.used, resellable: t.resellable, nonce: t.nonce } : { issued: false, used: false, nonce: 0 };
    },

    async ownerOf(tokenId) {
      const t = state.tickets.get(Number(tokenId));
      return t && !t.used ? t.owner : null;
    },
  };
}

module.exports = { createFakeChain, revert };
