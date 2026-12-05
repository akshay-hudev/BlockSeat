// Runs the backend's real chain service (backend/services/chain.js) and wallet signing against
// this contract on Hardhat's in-process network. This catches ABI drift, EIP-712 domain or type
// mismatches between the API and the contract, and broken idempotency checks.
const path = require("path");
const crypto = require("crypto");
const { expect } = require("chai");
const hre = require("hardhat");

const backendDir = path.join(__dirname, "..", "..", "backend");
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "silent";
const backendEthers = require(path.join(backendDir, "node_modules", "ethers"));
const { createChainService, revertName } = require(path.join(backendDir, "services", "chain"));
const { createWalletService } = require(path.join(backendDir, "services", "wallets"));

describe("backend chain service against the deployed contract", function () {
  let chain;
  let wallets;
  let seller;
  let buyer;

  before(async function () {
    const [admin] = await hre.ethers.getSigners();
    const contract = await (await hre.ethers.getContractFactory("BlockSeatTicket")).deploy(admin.address);
    const operatorKey = backendEthers.hexlify(backendEthers.randomBytes(32));
    const operatorAddress = new backendEthers.Wallet(operatorKey).address;
    await hre.network.provider.send("hardhat_setBalance", [operatorAddress, "0x56BC75E2D63100000"]);
    await contract.grantRole(await contract.OPERATOR_ROLE(), operatorAddress);
    await contract.grantRole(await contract.GATE_ROLE(), operatorAddress);

    const provider = new backendEthers.BrowserProvider(hre.network.provider);
    provider.pollingInterval = 50;
    chain = createChainService({
      chainId: Number((await hre.ethers.provider.getNetwork()).chainId),
      contractAddress: await contract.getAddress(),
      operatorPrivateKey: operatorKey,
      provider,
    });
    wallets = createWalletService({ encryptionKey: crypto.randomBytes(32) });
    seller = wallets.createWallet();
    buyer = wallets.createWallet();
  });

  const authFor = async (overrides) => {
    const auth = {
      tokenId: "1",
      buyer: backendEthers.ZeroAddress,
      price: "990000",
      nonce: "0",
      deadline: String(Math.floor(Date.now() / 1000) + 3600),
      ...overrides,
    };
    const signature = await wallets.signResaleAuthorization(seller.encryptedPrivateKey, chain.domain, auth);
    return { ...auth, signature };
  };

  it("is ready and creates an event once", async function () {
    expect(await chain.isReady()).to.equal(true);
    const args = { eventId: "Match-001", organizer: chain.operatorAddress, resaleCapBps: 11000, maxPerWallet: 4, resaleOpen: true };
    expect((await chain.createEvent(args)).txHash).to.match(/^0x[0-9a-f]{64}$/);
    expect((await chain.createEvent(args)).alreadyApplied).to.equal(true);
  });

  it("mints, and a retried mint is detected instead of resent", async function () {
    const args = { to: seller.address, tokenId: 1, eventId: "Match-001", seat: "S1-1", faceValuePaise: 900000, resellable: true };
    expect((await chain.mint(args)).alreadyApplied).to.equal(false);
    expect((await chain.mint(args)).alreadyApplied).to.equal(true);
    expect(await chain.ownerOf(1)).to.equal(seller.address);
    expect((await chain.getTicket(1)).nonce).to.equal(0);
  });

  it("resells with the seller's custodial EIP-712 signature, once per payment", async function () {
    const resale = { authorization: await authFor(), to: buyer.address, paymentRef: chain.paymentRef("pay_000000000001") };
    expect((await chain.resell(resale)).alreadyApplied).to.equal(false);
    expect(await chain.ownerOf(1)).to.equal(buyer.address);
    expect((await chain.resell(resale)).alreadyApplied).to.equal(true);
  });

  it("surfaces contract rejections by name", async function () {
    await chain.mint({ to: seller.address, tokenId: 2, eventId: "Match-001", seat: "S1-2", faceValuePaise: 900000, resellable: true });
    const overCap = { authorization: await authFor({ tokenId: "2", price: "990001" }), to: buyer.address, paymentRef: chain.paymentRef("pay_000000000002") };
    let error;
    try {
      await chain.resell(overCap);
    } catch (e) {
      error = e;
    }
    expect(revertName(error)).to.equal("PriceAboveCap");
  });

  it("relays the organizer's resale policy", async function () {
    await chain.setResalePolicy({ eventId: "Match-001", resaleCapBps: 10000, resaleOpen: false });
    const again = await chain.setResalePolicy({ eventId: "Match-001", resaleCapBps: 10000, resaleOpen: false });
    expect(again.alreadyApplied).to.equal(true);
  });

  it("burns on entry once", async function () {
    expect((await chain.admitAndBurn(1)).alreadyApplied).to.equal(false);
    expect(await chain.ownerOf(1)).to.equal(null);
    expect((await chain.admitAndBurn(1)).alreadyApplied).to.equal(true);
  });
});
