// Thin, typed wrapper around the BlockSeatTicket contract. Routes and services depend on this
// interface only, which keeps them testable with an in-memory fake (tests/helpers/fakeChain.js).
const { ethers } = require("ethers");
const abi = require("../chain/BlockSeatTicket.abi.json");
const { sendWithRetry } = require("../utils/txRetry");

/** Serialises nonce assignment per signer; confirmation waits still run in parallel. */
function createSender(signer) {
  const managed = new ethers.NonceManager(signer);
  let tail = Promise.resolve();
  const send = (contract, method, args) => {
    const run = tail.then(async () => {
      try {
        return await contract.connect(managed)[method](...args);
      } catch (error) {
        managed.reset();
        throw error;
      }
    });
    tail = run.catch(() => undefined);
    return run;
  };
  return { address: signer.address, send };
}

/** `provider` may be injected (the contract integration test passes Hardhat's in-process network). */
function createChainService({ rpcUrl, chainId, contractAddress, operatorPrivateKey, gatePrivateKey, provider: injected }) {
  const network = ethers.Network.from(chainId);
  const provider = injected || new ethers.JsonRpcProvider(rpcUrl, network, { staticNetwork: network });
  const operatorWallet = new ethers.Wallet(operatorPrivateKey, provider);
  const operator = createSender(operatorWallet);
  const gate =
    gatePrivateKey && gatePrivateKey.toLowerCase() !== operatorPrivateKey.toLowerCase()
      ? createSender(new ethers.Wallet(gatePrivateKey, provider))
      : operator;
  const contract = new ethers.Contract(contractAddress, abi, provider);

  const eventKey = (eventId) => ethers.id(eventId);

  const getTicket = async (tokenId) => {
    const t = await contract.getTicket(tokenId);
    return {
      issued: t.issued,
      used: t.used,
      resellable: t.resellable,
      nonce: Number(t.nonce),
      faceValue: BigInt(t.faceValue),
      eventKey: t.eventKey,
    };
  };

  return {
    domain: { name: "BlockSeatTicket", version: "1", chainId, verifyingContract: contractAddress },
    operatorAddress: operator.address,
    eventKey,

    async isReady() {
      await provider.getBlockNumber();
      return true;
    },

    async createEvent({ eventId, organizer, resaleCapBps, maxPerWallet, resaleOpen }) {
      return sendWithRetry(
        () => operator.send(contract, "createEvent", [eventId, organizer, resaleCapBps, maxPerWallet, resaleOpen]),
        {
          label: `createEvent:${eventId}`,
          isAlreadyApplied: async () => (await contract.eventConfig(eventKey(eventId))).exists,
        }
      );
    },

    /** Requires the operator to hold the event's organizer role (granted when it created the event). */
    async setResalePolicy({ eventId, resaleCapBps, resaleOpen }) {
      return sendWithRetry(
        () => operator.send(contract, "setResalePolicy", [eventKey(eventId), resaleCapBps, resaleOpen]),
        {
          label: `setResalePolicy:${eventId}`,
          isAlreadyApplied: async () => {
            const config = await contract.eventConfig(eventKey(eventId));
            return Number(config.resaleCapBps) === resaleCapBps && config.resaleOpen === resaleOpen;
          },
        }
      );
    },

    async mint({ to, tokenId, eventId, seat, faceValuePaise, resellable }) {
      const key = eventKey(eventId);
      return sendWithRetry(
        () => operator.send(contract, "mint", [to, tokenId, key, seat, faceValuePaise, resellable]),
        {
          label: `mint:${tokenId}`,
          isAlreadyApplied: async () => (await contract.tokenOfSeat(key, seat)) === BigInt(tokenId),
        }
      );
    },

    async resell({ authorization, to, paymentRef }) {
      const { signature, ...auth } = authorization;
      return sendWithRetry(() => operator.send(contract, "resell", [auth, to, paymentRef, signature]), {
        label: `resell:${auth.tokenId}`,
        isAlreadyApplied: () => contract.isPaymentRefUsed(paymentRef),
      });
    },

    async admitAndBurn(tokenId) {
      return sendWithRetry(() => gate.send(contract, "admitAndBurn", [tokenId]), {
        label: `admit:${tokenId}`,
        isAlreadyApplied: async () => (await getTicket(tokenId)).used,
      });
    },

    getTicket,

    /** Current on-chain owner, or null when the token does not exist (never minted or burned). */
    async ownerOf(tokenId) {
      try {
        return await contract.ownerOf(tokenId);
      } catch (error) {
        if (error.code === "CALL_EXCEPTION") return null;
        throw error;
      }
    },

    paymentRef: (paymentId) => ethers.id(`razorpay:${paymentId}`),
  };
}

const contractInterface = new ethers.Interface(abi);

/**
 * Name of the contract custom error behind a failed call, if any. Reverts raised while a signer
 * estimates gas are not decoded by ethers, so the raw revert data is parsed against the ABI.
 */
function revertName(error) {
  if (error?.revert?.name) return error.revert.name;
  const data = error?.data ?? error?.info?.error?.data;
  if (typeof data !== "string" || data.length < 10) return null;
  try {
    return contractInterface.parseError(data)?.name ?? null;
  } catch {
    return null;
  }
}

module.exports = { createChainService, revertName };
