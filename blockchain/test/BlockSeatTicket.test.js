const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { expect } = require("chai");
const { ethers } = require("hardhat");

const EVENT_ID = "Match-001";
const OTHER_EVENT_ID = "Match-002";
const FACE_VALUE = 350_000n; // Rs 3,500 in paise
const CAP_BPS = 11_000; // 110% of face value
const CAP = (FACE_VALUE * BigInt(CAP_BPS)) / 10_000n;
const MAX_PER_WALLET = 4;

const AUTH_TYPES = {
  ResaleAuthorization: [
    { name: "tokenId", type: "uint256" },
    { name: "buyer", type: "address" },
    { name: "price", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

let refCounter = 0;
const nextPaymentRef = () => ethers.id(`pay_test_${++refCounter}`);

async function deployFixture() {
  const [admin, operator, gate, organizer, otherOrganizer, alice, bob, carol, outsider] = await ethers.getSigners();
  const factory = await ethers.getContractFactory("BlockSeatTicket");
  const ticket = await factory.deploy(admin.address);

  const OPERATOR_ROLE = await ticket.OPERATOR_ROLE();
  const GATE_ROLE = await ticket.GATE_ROLE();
  await ticket.grantRole(OPERATOR_ROLE, operator.address);
  await ticket.grantRole(GATE_ROLE, gate.address);

  await ticket.connect(operator).createEvent(EVENT_ID, organizer.address, CAP_BPS, MAX_PER_WALLET, true);
  await ticket.connect(operator).createEvent(OTHER_EVENT_ID, otherOrganizer.address, CAP_BPS, MAX_PER_WALLET, true);

  return {
    ticket,
    eventKey: ethers.id(EVENT_ID),
    otherEventKey: ethers.id(OTHER_EVENT_ID),
    OPERATOR_ROLE,
    GATE_ROLE,
    admin,
    operator,
    gate,
    organizer,
    otherOrganizer,
    alice,
    bob,
    carol,
    outsider,
  };
}

async function mintFixture() {
  const fx = await deployFixture();
  await fx.ticket.connect(fx.operator).mint(fx.alice.address, 1, fx.eventKey, "W1-1", FACE_VALUE, true);
  await fx.ticket.connect(fx.operator).mint(fx.alice.address, 2, fx.eventKey, "W1-2", FACE_VALUE, false);
  return fx;
}

async function signAuthorization(ticket, signer, auth) {
  const { chainId } = await ethers.provider.getNetwork();
  const domain = { name: "BlockSeatTicket", version: "1", chainId, verifyingContract: await ticket.getAddress() };
  return signer.signTypedData(domain, AUTH_TYPES, auth);
}

/** Builds and signs an authorization with sensible defaults; reading `.tx` submits it as the operator. */
async function resell(fx, overrides = {}) {
  const { ticket, operator, alice, bob } = fx;
  const tokenId = overrides.tokenId ?? 1n;
  const onChain = await ticket.getTicket(tokenId);
  const auth = {
    tokenId,
    buyer: overrides.buyer ?? ethers.ZeroAddress,
    price: overrides.price ?? CAP,
    nonce: overrides.nonce ?? onChain.nonce,
    deadline: overrides.deadline ?? BigInt(await time.latest()) + 3600n,
  };
  const signer = overrides.signer ?? alice;
  const signature = overrides.signature ?? (await signAuthorization(ticket, signer, auth));
  const to = overrides.to ?? bob.address;
  const paymentRef = overrides.paymentRef ?? nextPaymentRef();
  const caller = overrides.caller ?? operator;
  // The transaction is only sent when `tx` is first read, so a test can sign an authorization now
  // and submit it later (or never).
  let sent;
  return {
    auth,
    signature,
    paymentRef,
    to,
    get tx() {
      sent ??= ticket.connect(caller).resell(auth, to, paymentRef, signature);
      return sent;
    },
  };
}

describe("BlockSeatTicket", function () {
  describe("deployment", function () {
    it("grants DEFAULT_ADMIN_ROLE to the constructor argument and sets metadata", async function () {
      const { ticket, admin } = await loadFixture(deployFixture);
      expect(await ticket.hasRole(await ticket.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);
      expect(await ticket.name()).to.equal("BlockSeat Ticket");
      expect(await ticket.symbol()).to.equal("BSTIX");
    });

    it("rejects a zero admin", async function () {
      const factory = await ethers.getContractFactory("BlockSeatTicket");
      await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "ZeroAddress");
    });

    it("supports the ERC-721 and AccessControl interfaces", async function () {
      const { ticket } = await loadFixture(deployFixture);
      expect(await ticket.supportsInterface("0x80ac58cd")).to.equal(true); // ERC721
      expect(await ticket.supportsInterface("0x7965db0b")).to.equal(true); // IAccessControl
      expect(await ticket.supportsInterface("0xffffffff")).to.equal(false);
    });

    it("derives event and seat keys deterministically", async function () {
      const { ticket, eventKey } = await loadFixture(deployFixture);
      expect(await ticket.eventKeyOf(EVENT_ID)).to.equal(eventKey);
      expect(await ticket.seatKeyOf(eventKey, "W1-1")).to.equal(
        ethers.solidityPackedKeccak256(["bytes32", "string"], [eventKey, "W1-1"])
      );
    });
  });

  describe("events and per-event organizer role", function () {
    it("creates an event, stores its policy and grants the organizer role for that event only", async function () {
      const { ticket, eventKey, otherEventKey, organizer } = await loadFixture(deployFixture);
      const config = await ticket.eventConfig(eventKey);
      expect(config.exists).to.equal(true);
      expect(config.resaleOpen).to.equal(true);
      expect(config.resaleCapBps).to.equal(CAP_BPS);
      expect(config.maxPerWallet).to.equal(MAX_PER_WALLET);
      expect(await ticket.hasRole(await ticket.organizerRole(eventKey), organizer.address)).to.equal(true);
      expect(await ticket.hasRole(await ticket.organizerRole(otherEventKey), organizer.address)).to.equal(false);
    });

    it("emits EventCreated and ResalePolicyUpdated", async function () {
      const { ticket, operator, organizer } = await loadFixture(deployFixture);
      const key = ethers.id("Match-009");
      await expect(ticket.connect(operator).createEvent("Match-009", organizer.address, 12_000, 2, false))
        .to.emit(ticket, "EventCreated")
        .withArgs(key, "Match-009", organizer.address, 12_000, 2)
        .and.to.emit(ticket, "ResalePolicyUpdated")
        .withArgs(key, 12_000, false);
    });

    it("only the operator can create events", async function () {
      const { ticket, outsider, organizer, OPERATOR_ROLE } = await loadFixture(deployFixture);
      await expect(ticket.connect(outsider).createEvent("Match-010", organizer.address, CAP_BPS, 4, true))
        .to.be.revertedWithCustomError(ticket, "AccessControlUnauthorizedAccount")
        .withArgs(outsider.address, OPERATOR_ROLE);
    });

    it("rejects duplicate events and invalid parameters", async function () {
      const { ticket, operator, organizer, eventKey } = await loadFixture(deployFixture);
      const op = ticket.connect(operator);
      await expect(op.createEvent(EVENT_ID, organizer.address, CAP_BPS, 4, true))
        .to.be.revertedWithCustomError(ticket, "EventAlreadyExists")
        .withArgs(eventKey);
      await expect(op.createEvent("", organizer.address, CAP_BPS, 4, true)).to.be.revertedWithCustomError(
        ticket,
        "EmptyEventId"
      );
      await expect(op.createEvent("M-3", ethers.ZeroAddress, CAP_BPS, 4, true)).to.be.revertedWithCustomError(
        ticket,
        "ZeroAddress"
      );
      await expect(op.createEvent("M-3", organizer.address, 9_999, 4, true))
        .to.be.revertedWithCustomError(ticket, "InvalidResaleCap")
        .withArgs(9_999);
      await expect(op.createEvent("M-3", organizer.address, 20_001, 4, true))
        .to.be.revertedWithCustomError(ticket, "InvalidResaleCap")
        .withArgs(20_001);
      await expect(op.createEvent("M-3", organizer.address, CAP_BPS, 0, true))
        .to.be.revertedWithCustomError(ticket, "InvalidWalletLimit")
        .withArgs(0);
      await expect(op.createEvent("M-3", organizer.address, CAP_BPS, 11, true))
        .to.be.revertedWithCustomError(ticket, "InvalidWalletLimit")
        .withArgs(11);
    });

    it("lets the event's organizer change the cap and close resale", async function () {
      const { ticket, organizer, eventKey } = await loadFixture(deployFixture);
      await expect(ticket.connect(organizer).setResalePolicy(eventKey, 10_000, false))
        .to.emit(ticket, "ResalePolicyUpdated")
        .withArgs(eventKey, 10_000, false);
      const config = await ticket.eventConfig(eventKey);
      expect(config.resaleCapBps).to.equal(10_000);
      expect(config.resaleOpen).to.equal(false);
    });

    it("rejects policy changes from another event's organizer, the operator or the admin", async function () {
      const { ticket, eventKey, otherOrganizer, operator, admin } = await loadFixture(deployFixture);
      const role = await ticket.organizerRole(eventKey);
      for (const signer of [otherOrganizer, operator, admin]) {
        await expect(ticket.connect(signer).setResalePolicy(eventKey, 12_000, true))
          .to.be.revertedWithCustomError(ticket, "AccessControlUnauthorizedAccount")
          .withArgs(signer.address, role);
      }
    });

    it("enforces cap bounds on policy updates", async function () {
      const { ticket, organizer, eventKey } = await loadFixture(deployFixture);
      await expect(ticket.connect(organizer).setResalePolicy(eventKey, 25_000, true))
        .to.be.revertedWithCustomError(ticket, "InvalidResaleCap")
        .withArgs(25_000);
    });

    it("rejects a policy update for an event that does not exist, even from a role holder", async function () {
      const { ticket, admin, organizer } = await loadFixture(deployFixture);
      const ghostKey = ethers.id("Ghost-1");
      await ticket.connect(admin).grantRole(await ticket.organizerRole(ghostKey), organizer.address);
      await expect(ticket.connect(organizer).setResalePolicy(ghostKey, CAP_BPS, true))
        .to.be.revertedWithCustomError(ticket, "EventNotFound")
        .withArgs(ghostKey);
    });
  });

  describe("minting", function () {
    it("mints to the buyer and records the ticket", async function () {
      const { ticket, operator, alice, eventKey } = await loadFixture(deployFixture);
      await expect(ticket.connect(operator).mint(alice.address, 7, eventKey, "S2-4", FACE_VALUE, true))
        .to.emit(ticket, "TicketMinted")
        .withArgs(7, eventKey, alice.address, "S2-4", FACE_VALUE, true);
      expect(await ticket.ownerOf(7)).to.equal(alice.address);
      const t = await ticket.getTicket(7);
      expect(t.eventKey).to.equal(eventKey);
      expect(t.faceValue).to.equal(FACE_VALUE);
      expect(t.resellable).to.equal(true);
      expect(t.issued).to.equal(true);
      expect(t.used).to.equal(false);
      expect(await ticket.tokenOfSeat(eventKey, "S2-4")).to.equal(7);
      expect(await ticket.ticketsHeld(eventKey, alice.address)).to.equal(1);
      expect(await ticket.maxResalePrice(7)).to.equal(CAP);
    });

    it("only the operator can mint", async function () {
      const { ticket, alice, eventKey, OPERATOR_ROLE } = await loadFixture(deployFixture);
      await expect(ticket.connect(alice).mint(alice.address, 7, eventKey, "S2-4", FACE_VALUE, true))
        .to.be.revertedWithCustomError(ticket, "AccessControlUnauthorizedAccount")
        .withArgs(alice.address, OPERATOR_ROLE);
    });

    it("rejects invalid mint parameters", async function () {
      const { ticket, operator, alice } = await loadFixture(deployFixture);
      const op = ticket.connect(operator);
      const eventKey = ethers.id(EVENT_ID);
      const ghost = ethers.id("Ghost-1");
      await expect(op.mint(alice.address, 7, ghost, "A", FACE_VALUE, true))
        .to.be.revertedWithCustomError(ticket, "EventNotFound")
        .withArgs(ghost);
      await expect(op.mint(ethers.ZeroAddress, 7, eventKey, "A", FACE_VALUE, true)).to.be.revertedWithCustomError(
        ticket,
        "ZeroAddress"
      );
      await expect(op.mint(alice.address, 0, eventKey, "A", FACE_VALUE, true)).to.be.revertedWithCustomError(
        ticket,
        "InvalidTokenId"
      );
      await expect(op.mint(alice.address, 7, eventKey, "A", 0, true)).to.be.revertedWithCustomError(
        ticket,
        "InvalidFaceValue"
      );
    });

    it("issues each token id and each seat once (idempotent retries revert)", async function () {
      const { ticket, operator, alice, bob, eventKey } = await loadFixture(mintFixture);
      const op = ticket.connect(operator);
      await expect(op.mint(bob.address, 1, eventKey, "X-1", FACE_VALUE, true))
        .to.be.revertedWithCustomError(ticket, "TokenAlreadyIssued")
        .withArgs(1);
      await expect(op.mint(alice.address, 99, eventKey, "W1-1", FACE_VALUE, true))
        .to.be.revertedWithCustomError(ticket, "SeatAlreadyIssued")
        .withArgs(eventKey, "W1-1");
    });

    it("never re-mints a burned ticket or its seat", async function () {
      const { ticket, operator, gate, alice, eventKey } = await loadFixture(mintFixture);
      await ticket.connect(gate).admitAndBurn(1);
      const op = ticket.connect(operator);
      await expect(op.mint(alice.address, 1, eventKey, "Z-1", FACE_VALUE, true))
        .to.be.revertedWithCustomError(ticket, "TokenAlreadyIssued")
        .withArgs(1);
      await expect(op.mint(alice.address, 50, eventKey, "W1-1", FACE_VALUE, true)).to.be.revertedWithCustomError(
        ticket,
        "SeatAlreadyIssued"
      );
    });

    it("lets the same seat label exist in different events", async function () {
      const { ticket, operator, alice, otherEventKey } = await loadFixture(mintFixture);
      await expect(ticket.connect(operator).mint(alice.address, 3, otherEventKey, "W1-1", FACE_VALUE, true)).to.not.be
        .reverted;
    });

    it("enforces the per-event wallet limit", async function () {
      const { ticket, operator, alice, eventKey, otherEventKey } = await loadFixture(mintFixture);
      const op = ticket.connect(operator);
      await op.mint(alice.address, 3, eventKey, "W1-3", FACE_VALUE, true);
      await op.mint(alice.address, 4, eventKey, "W1-4", FACE_VALUE, true);
      await expect(op.mint(alice.address, 5, eventKey, "W1-5", FACE_VALUE, true))
        .to.be.revertedWithCustomError(ticket, "WalletLimitReached")
        .withArgs(alice.address, eventKey);
      // The limit is per event.
      await expect(op.mint(alice.address, 5, otherEventKey, "W1-5", FACE_VALUE, true)).to.not.be.reverted;
    });

    it("maxResalePrice reverts for unknown tokens", async function () {
      const { ticket } = await loadFixture(deployFixture);
      await expect(ticket.maxResalePrice(404)).to.be.revertedWithCustomError(ticket, "TicketNotFound").withArgs(404);
    });
  });

  describe("transfer restrictions (soulbound outside resell)", function () {
    it("blocks transferFrom by the owner, even for resellable seats", async function () {
      const { ticket, alice, bob } = await loadFixture(mintFixture);
      await expect(ticket.connect(alice).transferFrom(alice.address, bob.address, 1))
        .to.be.revertedWithCustomError(ticket, "TransferRestricted")
        .withArgs(1);
    });

    it("blocks both safeTransferFrom overloads", async function () {
      const { ticket, alice, bob } = await loadFixture(mintFixture);
      await expect(
        ticket.connect(alice)["safeTransferFrom(address,address,uint256)"](alice.address, bob.address, 1)
      ).to.be.revertedWithCustomError(ticket, "TransferRestricted");
      await expect(
        ticket.connect(alice)["safeTransferFrom(address,address,uint256,bytes)"](alice.address, bob.address, 2, "0x")
      ).to.be.revertedWithCustomError(ticket, "TransferRestricted");
    });

    it("blocks the operator and admin from moving tickets with transferFrom", async function () {
      const { ticket, alice, bob, operator, admin } = await loadFixture(mintFixture);
      for (const signer of [operator, admin]) {
        await expect(ticket.connect(signer).transferFrom(alice.address, bob.address, 1)).to.be.reverted;
      }
      expect(await ticket.ownerOf(1)).to.equal(alice.address);
    });

    it("disables approvals entirely", async function () {
      const { ticket, alice, bob } = await loadFixture(mintFixture);
      await expect(ticket.connect(alice).approve(bob.address, 1)).to.be.revertedWithCustomError(
        ticket,
        "ApprovalsDisabled"
      );
      await expect(ticket.connect(alice).setApprovalForAll(bob.address, true)).to.be.revertedWithCustomError(
        ticket,
        "ApprovalsDisabled"
      );
    });
  });

  describe("resale", function () {
    it("moves the ticket at a price up to the cap and records the resale", async function () {
      const fx = await loadFixture(mintFixture);
      const { ticket, alice, bob, eventKey } = fx;
      const { tx, paymentRef } = await resell(fx, { price: CAP });
      await expect(tx).to.emit(ticket, "TicketResold").withArgs(1, alice.address, bob.address, CAP, paymentRef);
      expect(await ticket.ownerOf(1)).to.equal(bob.address);
      const t = await ticket.getTicket(1);
      expect(t.resaleCount).to.equal(1);
      expect(t.nonce).to.equal(1);
      expect(await ticket.isPaymentRefUsed(paymentRef)).to.equal(true);
      expect(await ticket.ticketsHeld(eventKey, alice.address)).to.equal(1);
      expect(await ticket.ticketsHeld(eventKey, bob.address)).to.equal(1);
    });

    it("rejects a price one unit above the cap", async function () {
      const fx = await loadFixture(mintFixture);
      const { tx } = await resell(fx, { price: CAP + 1n });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "PriceAboveCap").withArgs(CAP + 1n, CAP);
    });

    it("applies the organizer's updated cap to later resales", async function () {
      const fx = await loadFixture(mintFixture);
      await fx.ticket.connect(fx.organizer).setResalePolicy(fx.eventKey, 10_000, true);
      expect(await fx.ticket.maxResalePrice(1)).to.equal(FACE_VALUE);
      const over = await resell(fx, { price: FACE_VALUE + 1n });
      await expect(over.tx).to.be.revertedWithCustomError(fx.ticket, "PriceAboveCap").withArgs(FACE_VALUE + 1n, FACE_VALUE);
      const atFace = await resell(fx, { price: FACE_VALUE });
      await expect(atFace.tx).to.not.be.reverted;
    });

    it("rejects resale of a non-resellable (soulbound) seat even with a valid owner signature", async function () {
      const fx = await loadFixture(mintFixture);
      const { tx } = await resell(fx, { tokenId: 2n, price: FACE_VALUE });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "SeatNotResellable").withArgs(2);
      expect(await fx.ticket.ownerOf(2)).to.equal(fx.alice.address);
    });

    it("rejects resale while the organizer has closed resale", async function () {
      const fx = await loadFixture(mintFixture);
      await fx.ticket.connect(fx.organizer).setResalePolicy(fx.eventKey, CAP_BPS, false);
      const { tx } = await resell(fx);
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "ResaleClosed").withArgs(fx.eventKey);
    });

    it("only the operator can submit a resale, even the owner cannot", async function () {
      const fx = await loadFixture(mintFixture);
      const { tx } = await resell(fx, { caller: fx.alice });
      await expect(tx)
        .to.be.revertedWithCustomError(fx.ticket, "AccessControlUnauthorizedAccount")
        .withArgs(fx.alice.address, fx.OPERATOR_ROLE);
    });

    it("rejects an authorization not signed by the current owner", async function () {
      const fx = await loadFixture(mintFixture);
      const { tx } = await resell(fx, { signer: fx.operator });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "InvalidSellerSignature");
    });

    it("rejects a signature over a different price", async function () {
      const fx = await loadFixture(mintFixture);
      const deadline = BigInt(await time.latest()) + 3600n;
      const signed = { tokenId: 1n, buyer: ethers.ZeroAddress, price: FACE_VALUE, nonce: 0n, deadline };
      const signature = await signAuthorization(fx.ticket, fx.alice, signed);
      const { tx } = await resell(fx, { price: CAP, deadline, signature });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "InvalidSellerSignature");
    });

    it("rejects replaying an authorization after the ticket was resold", async function () {
      const fx = await loadFixture(mintFixture);
      const first = await resell(fx);
      await first.tx;
      // Old owner's signature with the old nonce: stale.
      const replay = await resell(fx, { signature: first.signature, nonce: 0n, to: fx.carol.address });
      await expect(replay.tx).to.be.revertedWithCustomError(fx.ticket, "StaleAuthorization").withArgs(1, 0);
    });

    it("rejects an expired authorization", async function () {
      const fx = await loadFixture(mintFixture);
      const deadline = BigInt(await time.latest()) + 60n;
      const pending = await resell(fx, { deadline });
      await time.increase(120);
      const { tx } = await resell(fx, { deadline, signature: pending.signature });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "AuthorizationExpired").withArgs(deadline);
    });

    it("restricts a buyer-specific authorization to that buyer", async function () {
      const fx = await loadFixture(mintFixture);
      const wrong = await resell(fx, { buyer: fx.bob.address, to: fx.carol.address });
      await expect(wrong.tx).to.be.revertedWithCustomError(fx.ticket, "BuyerNotAuthorized").withArgs(fx.carol.address);
      const right = await resell(fx, { buyer: fx.bob.address, to: fx.bob.address });
      await expect(right.tx).to.not.be.reverted;
    });

    it("never accepts the same payment reference twice", async function () {
      const fx = await loadFixture(mintFixture);
      const first = await resell(fx);
      await first.tx;
      // Bob resells to Carol but the operator reuses Alice->Bob's payment reference.
      const second = await resell(fx, { signer: fx.bob, to: fx.carol.address, paymentRef: first.paymentRef });
      await expect(second.tx)
        .to.be.revertedWithCustomError(fx.ticket, "PaymentRefAlreadyUsed")
        .withArgs(first.paymentRef);
    });

    it("rejects a zero payment reference, a zero buyer and the seller as buyer", async function () {
      const fx = await loadFixture(mintFixture);
      await expect((await resell(fx, { paymentRef: ethers.ZeroHash })).tx).to.be.revertedWithCustomError(
        fx.ticket,
        "InvalidPaymentRef"
      );
      await expect((await resell(fx, { to: ethers.ZeroAddress })).tx).to.be.revertedWithCustomError(
        fx.ticket,
        "ZeroAddress"
      );
      await expect((await resell(fx, { to: fx.alice.address })).tx).to.be.revertedWithCustomError(
        fx.ticket,
        "BuyerIsSeller"
      );
    });

    it("enforces the buyer's per-event wallet limit", async function () {
      const fx = await loadFixture(mintFixture);
      const op = fx.ticket.connect(fx.operator);
      for (let i = 0; i < MAX_PER_WALLET; i += 1) {
        await op.mint(fx.bob.address, 10 + i, fx.eventKey, `N1-${i}`, FACE_VALUE, true);
      }
      const { tx } = await resell(fx);
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "WalletLimitReached").withArgs(fx.bob.address, fx.eventKey);
    });

    it("rejects resale of a ticket that does not exist", async function () {
      const fx = await loadFixture(mintFixture);
      const auth = { tokenId: 404n, buyer: ethers.ZeroAddress, price: 1n, nonce: 0n, deadline: 2n ** 40n };
      await expect(
        fx.ticket.connect(fx.operator).resell(auth, fx.bob.address, nextPaymentRef(), "0x")
      ).to.be.revertedWithCustomError(fx.ticket, "TicketNotFound").withArgs(404);
    });

    it("lets a self-custodied owner revoke outstanding authorizations", async function () {
      const fx = await loadFixture(mintFixture);
      const pending = await resell(fx);
      await expect(fx.ticket.connect(fx.alice).revokeResaleAuthorizations(1))
        .to.emit(fx.ticket, "ResaleAuthorizationsRevoked")
        .withArgs(1, 1);
      const { tx } = await resell(fx, { nonce: 0n, signature: pending.signature, deadline: pending.auth.deadline });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "StaleAuthorization").withArgs(1, 0);
      await expect(fx.ticket.connect(fx.bob).revokeResaleAuthorizations(1))
        .to.be.revertedWithCustomError(fx.ticket, "NotTicketOwner")
        .withArgs(1);
    });

    it("accepts an ERC-1271 smart-wallet owner's signature", async function () {
      const fx = await loadFixture(deployFixture);
      const wallet = await (await ethers.getContractFactory("MockERC1271Wallet")).deploy(fx.carol.address);
      await fx.ticket.connect(fx.operator).mint(await wallet.getAddress(), 1, fx.eventKey, "E1-1", FACE_VALUE, true);
      const { tx } = await resell(fx, { signer: fx.carol });
      await expect(tx).to.not.be.reverted;
      expect(await fx.ticket.ownerOf(1)).to.equal(fx.bob.address);
      const bad = await resell(fx, { tokenId: 1n, signer: fx.outsider, to: fx.alice.address });
      await expect(bad.tx).to.be.revertedWithCustomError(fx.ticket, "InvalidSellerSignature");
    });

    it("keeps the resold ticket non-transferable for the new owner", async function () {
      const fx = await loadFixture(mintFixture);
      await (await resell(fx)).tx;
      await expect(
        fx.ticket.connect(fx.bob).transferFrom(fx.bob.address, fx.carol.address, 1)
      ).to.be.revertedWithCustomError(fx.ticket, "TransferRestricted");
    });
  });

  describe("entry", function () {
    it("burns the ticket on entry and keeps its record", async function () {
      const { ticket, gate, alice, eventKey } = await loadFixture(mintFixture);
      await expect(ticket.connect(gate).admitAndBurn(1))
        .to.emit(ticket, "TicketAdmitted")
        .withArgs(1, alice.address, gate.address);
      await expect(ticket.ownerOf(1)).to.be.revertedWithCustomError(ticket, "ERC721NonexistentToken").withArgs(1);
      const t = await ticket.getTicket(1);
      expect(t.used).to.equal(true);
      expect(t.issued).to.equal(true);
      expect(await ticket.ticketsHeld(eventKey, alice.address)).to.equal(1);
    });

    it("makes double entry impossible", async function () {
      const { ticket, gate } = await loadFixture(mintFixture);
      await ticket.connect(gate).admitAndBurn(1);
      await expect(ticket.connect(gate).admitAndBurn(1))
        .to.be.revertedWithCustomError(ticket, "TicketAlreadyUsed")
        .withArgs(1);
    });

    it("rejects admission of a ticket that was never minted", async function () {
      const { ticket, gate } = await loadFixture(mintFixture);
      await expect(ticket.connect(gate).admitAndBurn(404))
        .to.be.revertedWithCustomError(ticket, "TicketNotFound")
        .withArgs(404);
    });

    it("only gate staff can admit", async function () {
      const { ticket, operator, alice, GATE_ROLE } = await loadFixture(mintFixture);
      for (const signer of [operator, alice]) {
        await expect(ticket.connect(signer).admitAndBurn(1))
          .to.be.revertedWithCustomError(ticket, "AccessControlUnauthorizedAccount")
          .withArgs(signer.address, GATE_ROLE);
      }
    });

    it("cannot resell a ticket after entry", async function () {
      const fx = await loadFixture(mintFixture);
      const pending = await resell(fx);
      await fx.ticket.connect(fx.gate).admitAndBurn(1);
      const { tx } = await resell(fx, { signature: pending.signature, nonce: 0n, deadline: pending.auth.deadline });
      await expect(tx).to.be.revertedWithCustomError(fx.ticket, "TicketAlreadyUsed").withArgs(1);
    });
  });

  describe("role administration", function () {
    it("lets the admin revoke the operator, which then cannot mint", async function () {
      const { ticket, admin, operator, alice, eventKey, OPERATOR_ROLE } = await loadFixture(deployFixture);
      await ticket.connect(admin).revokeRole(OPERATOR_ROLE, operator.address);
      await expect(
        ticket.connect(operator).mint(alice.address, 1, eventKey, "A", FACE_VALUE, true)
      ).to.be.revertedWithCustomError(ticket, "AccessControlUnauthorizedAccount");
    });

    it("does not let non-admins grant roles", async function () {
      const { ticket, operator, alice, GATE_ROLE } = await loadFixture(deployFixture);
      await expect(ticket.connect(operator).grantRole(GATE_ROLE, alice.address)).to.be.revertedWithCustomError(
        ticket,
        "AccessControlUnauthorizedAccount"
      );
    });

    it("exposes the EIP-712 domain separator", async function () {
      const { ticket } = await loadFixture(deployFixture);
      const { chainId } = await ethers.provider.getNetwork();
      const expected = ethers.TypedDataEncoder.hashDomain({
        name: "BlockSeatTicket",
        version: "1",
        chainId,
        verifyingContract: await ticket.getAddress(),
      });
      expect(await ticket.domainSeparator()).to.equal(expected);
    });
  });
});
