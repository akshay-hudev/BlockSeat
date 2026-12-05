# BlockSeat

Event tickets as NFTs on Polygon, where the anti-scalping rules are enforced by the smart contract rather than by the UI: resale is capped at a price the organizer sets, concession seats cannot be transferred at all, and every ticket is burned when it is scanned at the gate.

> **Credit.** BlockSeat was originally developed with **H M Ajay** and **BKS**. H M Ajay led the original repository and wrote the first contract, OTP login, Razorpay integration and deployment setup; BKS wrote the Redis waiting room and CAPTCHA check; H M Akshay wrote the validation, transaction-retry and test layer, the non-resellable seat flag and owner verification. That history is preserved in this repository.
>
> **This version adds** on-chain enforcement (OpenZeppelin 5 contract with per-event organizer roles, a basis-point resale cap, soulbound seats, operator-attested resale with seller signatures, burn on entry), payment-bound idempotent minting, a real OTP flow, gate-role authorization with server-signed rotating QR codes, a rebuilt frontend, 147 automated tests and CI.

## Live demo

| | |
|---|---|
| Web app | https://blockseat-livid.vercel.app |
| API | https://blockseat-api.onrender.com ([`/health`](https://blockseat-api.onrender.com/health), [`/ready`](https://blockseat-api.onrender.com/ready)) |
| Contract (Polygon Amoy, chain 80002) | [`0x98Ded7785989E239B51f9F02D96c5Fe8e952F142`](https://amoy.polygonscan.com/address/0x98Ded7785989E239B51f9F02D96c5Fe8e952F142), source verified on [Sourcify](https://repo.sourcify.dev/80002/0x98Ded7785989E239B51f9F02D96c5Fe8e952F142) (exact match) |
| Deployment record | [`blockchain/deployments/amoy.json`](blockchain/deployments/amoy.json) |

**Demo mode, on purpose.** Everything runs on free tiers and test networks:

- **Login codes are shown on screen** (`OTP_PROVIDER=demo`, no SMS account), so phone numbers are not verified. Every page says so. Staff accounts (admin, gate) never get an on-screen code; their code goes to the server log, which only the operator can read.
- **Payments are Razorpay test mode.** No real money moves. Use a domestic test card such as `4386 2894 0766 0153`, any future expiry, any CVV, and any OTP on the test bank page. (`4111 1111 1111 1111` is treated as an international card and is declined unless the Razorpay account enables international payments.)
- **One testnet wallet holds the admin, operator and gate roles.** A real deployment should use three separate keys (and a hardware or KMS-backed admin key); the contract and backend already support that (`OPERATOR_ADDRESS`, `GATE_ADDRESS`, `GATE_PRIVATE_KEY`).
- **The API sleeps when idle** (Render free tier), so the first request after a while takes 30 to 60 seconds.

Measured on the live deployment (Amoy, 72 gwei): a mint used 201,192 gas (about 0.0146 POL), a capped resale 175,051 gas and burn on entry 68,249 gas. A gate admission, including waiting for the burn transaction, took 6.6 s end to end; a second scan of the same code was refused in 0.5 s.

## Contents

- [The problem](#the-problem)
- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Contract design](#contract-design)
- [Trust model](#trust-model)
- [API](#api)
- [Running locally](#running-locally)
- [Configuration](#configuration)
- [Testing](#testing)
- [Deployment](#deployment)
- [Limitations](#limitations)

## The problem

Ticket scalpers buy seats in bulk and resell them at several times face value. Most "NFT ticketing" demos claim to stop this but only check the price in the web app; anyone who calls the API directly, or the token's standard `transferFrom`, can move a ticket at any price. BlockSeat puts the rules in the contract so that the only way a ticket changes hands is a function that checks them.

## How it works

1. **Sign in** with a phone number and a one-time code. A first login creates an account, a BST ID (for example `BST-2026-00001`) and a custodial wallet.
2. **Buy.** Pick seats on the seat map. The server prices the order from its own seat records, holds the seats for 10 minutes and creates a Razorpay order. After Razorpay Checkout (test mode) succeeds, the browser sends Razorpay's signed result to the API, which verifies the signature, fetches the payment from Razorpay to check that it is captured and for the right amount, then mints one token per seat. Minting is keyed by the order, so a retried confirmation, the reconciler or a Razorpay webhook never mints twice. No webhook is required: if the buyer closes the tab after paying, or the chain is briefly unavailable, a background reconciler finds the captured payment and completes the order (or refunds it).
3. **Show your ticket.** The ticket page fetches a QR token signed by the server that is valid for 30 seconds and refreshes it automatically. The browser holds no secret, so it cannot produce codes on its own, and screenshots expire.
4. **Resell** (resellable seats only), either on the event's open market or as a private offer to a BST ID. The form shows the organizer's cap; the API refuses a higher price, and so does the contract. When a buyer pays, the server submits the seller's signed authorization and the payment reference to the contract, which moves the token.
5. **Enter.** Gate staff scan the QR code. The API checks the token signature, the QR version (bumped on every resale), and that the on-chain owner matches its record, then calls `admitAndBurn`. A second scan is refused.
6. **Verify.** Anyone can look up a token number and compare BlockSeat's record with the owner the contract reports.

Concession seats (row E1 in the default stadium template) are sold cheaper on the condition that they are not resold; they are minted as non-resellable and cannot move at all.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React SPA (Vite)"]
    RZP["Razorpay Checkout (test mode)"]
  end
  subgraph API["Express API"]
    Routes["Routes + zod validation\nhelmet, CORS allowlist, rate limits"]
    Services["Services: OTP, orders, resale,\nQR tokens, custodial wallets"]
    Chain["Chain service\n(ethers v6, nonce manager,\nidempotent retries)"]
  end
  Mongo[("MongoDB\nusers, events, seats,\norders, tickets, listings")]
  Redis[("Redis (optional)\nwaiting room")]
  Contract["BlockSeatTicket.sol\nPolygon Amoy"]
  RazorpayAPI["Razorpay API"]
  SMS["SMS provider\n(Twilio, optional)"]

  UI -- "REST + JWT" --> Routes
  UI --> RZP
  RZP -- "signed payment result" --> UI
  Routes --> Services
  Services --> Mongo
  Services --> Redis
  Services --> Chain
  Services -- "orders, payment checks, refunds" --> RazorpayAPI
  RazorpayAPI -. "payment.captured webhook (optional)" .-> Routes
  Services --> SMS
  Chain -- "operator and gate keys" --> Contract
```

| Folder | What it is |
|---|---|
| `blockchain/` | Hardhat project: `contracts/BlockSeatTicket.sol`, tests, deploy and ABI-export scripts |
| `backend/` | Express 5 API. `app.js` builds the app from injected dependencies; `server.js` wires the real ones |
| `frontend/` | React 18 + Vite SPA |
| `.github/workflows/ci.yml` | Contract tests with coverage and gas report, backend tests, frontend build |

MongoDB is the source of truth for things the chain does not know (phone numbers, BST IDs, seat holds, orders, listings). The contract is the source of truth for ownership, use and the resale rules; the API checks the chain before admitting anyone.

## Contract design

`blockchain/contracts/BlockSeatTicket.sol` (Solidity 0.8.24, OpenZeppelin 5.6: `ERC721`, `AccessControl`, `ReentrancyGuard`, `EIP712`, `SignatureChecker`).

**Roles**

| Role | Held by | Can |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` | Deployer wallet | Grant and revoke roles |
| `OPERATOR_ROLE` | Backend operator key | `createEvent`, `mint`, `resell` |
| `GATE_ROLE` | Backend gate key (may equal the operator) | `admitAndBurn` |
| `organizerRole(eventKey)` | One role per event, granted by `createEvent` | `setResalePolicy` for that event only |

**Rules the contract enforces**

- **Resale cap per event.** `resaleCapBps` is set per event between 10,000 (face value) and 20,000 (2x). `resell` reverts with `PriceAboveCap` when `price > faceValue * capBps / 10000`. The cap is read at resale time, so an organizer's change applies to tickets already sold.
- **No transfers outside `resell`.** `_update` is overridden: mints and burns are allowed, and a holder-to-holder move is allowed only while `resell` is executing. `transferFrom`, both `safeTransferFrom` overloads, `approve` and `setApprovalForAll` all revert, for every caller, including the operator and the admin.
- **Soulbound seats.** Seats minted with `resellable = false` are rejected by `resell` (`SeatNotResellable`), and the rule above means nothing else can move them.
- **Owner consent.** `resell` requires an EIP-712 `ResaleAuthorization(tokenId, buyer, price, nonce, deadline)` signed by the current owner (EOA or ERC-1271 wallet). The nonce increments on every resale, so a signature cannot be replayed; a self-custodied owner can revoke outstanding authorizations.
- **Single-use payment references.** Each resale records a `paymentRef` (the hash of the Razorpay payment id); reusing one reverts. This also makes a retried `resell` safe.
- **One entry per ticket.** `admitAndBurn` burns the token. Token ids and seats are marked as issued forever, so a burned ticket can never be minted again and a second admission reverts.
- **Per-event wallet limit** (`maxPerWallet`, at most 10) on mints and on resale buyers.
- Custom errors throughout, events for every state change (`EventCreated`, `ResalePolicyUpdated`, `TicketMinted`, `TicketResold`, `TicketAdmitted`, `ResaleAuthorizationsRevoked`), `nonReentrant` on state-changing operator functions, and `_mint` rather than `_safeMint` so minting makes no external call.

**Gas** (measured with `hardhat-gas-reporter` on the Hardhat network, optimizer 200 runs; averages over the test suite): `mint` 155,473, `resell` 141,185, `admitAndBurn` 51,809, `createEvent` 78,412, `setResalePolicy` 32,047; deployment 2,946,835.

## Trust model

Be precise about what is and is not trustless here.

**The contract guarantees**, whoever runs the backend:

- no ticket moves except through `resell`, and never at a recorded price above the event's cap;
- no ticket moves without a signature from its current owner;
- non-resellable seats never move;
- each payment reference is used at most once, and each ticket is admitted at most once.

**The operator (the BlockSeat backend) is trusted to:**

- **report the price that was actually paid.** Payment is in INR through Razorpay, which the contract cannot see. The backend only submits a resale after verifying Razorpay's signature and fetching the captured payment, and it uses that amount, but a malicious operator could record a lower price than a buyer paid off-platform. This is an operator-attested design, not an on-chain escrow;
- **hold users' keys.** Wallets are custodial. Keys are generated per user and encrypted with AES-256-GCM; the server decrypts a key only to sign a resale authorization after the owner asks for a listing. Because the server holds both the owner's key and the operator key, owner consent is, in practice, enforced by the server today. The contract is written so that self-custodied wallets (EOA or ERC-1271) work without changes;
- **mint only after payment**, and only to the buyer's wallet. Nothing on-chain links a mint to a payment.

In the live demo one wallet holds the admin, operator and gate roles, so whoever holds that key controls everything above. Splitting the roles across separate keys limits what a leaked operator or gate key can do (a gate key can only burn; an operator key cannot grant roles).

Moving payment on-chain (a payable or stablecoin escrow in `resell`) would remove the first assumption; non-custodial wallets would remove the second. Both are listed under [Limitations](#limitations).

## API

All errors use one shape: `{ "error": { "code", "message", "details?" }, "requestId" }`. Request bodies are validated with zod and unknown fields are stripped, so clients cannot send prices, token ids or owners.

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /health`, `GET /ready` | none | Liveness; readiness checks MongoDB and the RPC endpoint |
| `GET /config` | none | Public settings: demo mode, Razorpay key id, chain id, contract address |
| `POST /auth/otp/request`, `POST /auth/otp/verify`, `GET /auth/me` | none / JWT | Phone login |
| `GET /events`, `GET /events/:eventId` | none | Events and seat map |
| `PATCH /events/:eventId/resale-policy` | organizer of the event, or admin | Change cap and open or close resale (on-chain) |
| `POST /orders` | JWT + waiting-room pass | Hold seats and create a Razorpay order |
| `POST /orders/:orderId/confirm`, `GET /orders/:orderId` | JWT | Verify payment and mint; poll status |
| `GET /tickets`, `POST /tickets/:tokenId/qr` | JWT | Wallet; short-lived QR token |
| `GET /tickets/:tokenId/verify` | none | Public on-chain ownership check |
| `GET /resale/listings?eventId=`, `GET /resale/listings/mine` | none / JWT | Market and your listings and offers |
| `POST /resale/listings`, `DELETE /resale/listings/:id`, `POST /resale/listings/:id/decline` | JWT | List, cancel, decline an offer |
| `POST /resale/listings/:id/order`, `POST /resale/listings/:id/confirm` | JWT (+ waiting-room pass) | Reserve and pay; settle on-chain |
| `POST /gate/admit` | JWT + `gate` role | Verify QR, check on-chain owner, burn |
| `POST /admin/events`, `POST /admin/roles`, `GET /admin/staff`, `GET /admin/orders/attention` | JWT + `admin` role | Schedule events, manage staff, see orders that need follow-up |
| `POST /webhooks/razorpay` | HMAC signature | Optional: confirms purchases faster than the reconciler when the buyer closes the browser |

**Security measures:** configuration validated at startup with no secret defaults (the process exits listing every missing or weak variable, and refuses to reuse a secret for two purposes); OTP codes from `crypto.randomInt`, stored only as an HMAC, 5-minute expiry, 5 attempts counted atomically, single use, 30-second resend cooldown and 5 codes per phone per hour, plus IP and phone rate limits; JWTs pinned to HS256 with issuer and audience, roles read from the database on every request; helmet headers; CORS allowlist; timing-safe signature comparisons; seat holds and listing reservations claimed with atomic conditional updates; unique indexes on seat per event, token id, payment id and one active listing per ticket; pino structured logs with request ids and redaction of tokens and keys.

## Running locally

Prerequisites: Node.js 22, Docker (for MongoDB), and free [Razorpay test-mode keys](https://dashboard.razorpay.com/) if you want to try checkout.

```bash
# 1. Install
(cd blockchain && npm ci) && (cd backend && npm ci) && (cd frontend && npm ci)

# 2. MongoDB
docker run -d --name blockseat-mongo -p 27017:27017 mongo:7

# 3. Local chain (keep this terminal open) and contract
cd blockchain
npx hardhat node                    # prints funded test accounts and their keys
npx hardhat run scripts/deploy.js --network localhost   # in a second terminal
# -> address in blockchain/deployments/localhost.json; operator and gate roles go to account #0

# 4. API
cd ../backend
cp .env.example .env
# Set CONTRACT_ADDRESS from deployments/localhost.json, OPERATOR_PRIVATE_KEY to account #0's key
# from the `hardhat node` output, Razorpay test keys, BOOTSTRAP_ADMIN_PHONES to your number,
# and generate the secrets as described at the top of .env.example.
npm run seed     # creates three demo events in MongoDB and on the local chain
npm run dev      # http://localhost:5000 ; with OTP_PROVIDER=console codes appear in this log

# 5. Web app
cd ../frontend
cp .env.example .env    # VITE_API_BASE_URL=http://localhost:5000
npm run dev             # http://localhost:3000
```

To scan tickets, sign in with a bootstrap admin phone, open **Organizer**, grant your BST ID the `gate` role, and open **Gate scanner** on a phone or a second browser.

## Configuration

Backend (`backend/.env`, validated by `backend/config/env.js`):

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | no | `development`, `test` or `production` |
| `PORT` | no | Default 5000 |
| `CORS_ORIGINS` | yes | Comma-separated allowed browser origins |
| `TRUST_PROXY_HOPS` | no | Proxies in front of the API, so rate limits key on the real client IP. **3 on Render** (Cloudflare, then two Render proxies), measured by logging `req.ip` with a spoofed `X-Forwarded-For`: 1 and 2 gave internal or Cloudflare addresses, 3 gave the client's address and ignored the spoofed entry |
| `MONGO_URI` | yes | `mongodb://` or `mongodb+srv://` URI |
| `JWT_SECRET`, `QR_TOKEN_SECRET`, `QUEUE_PASS_SECRET`, `OTP_HMAC_SECRET` | yes | 32+ characters each, all different |
| `WALLET_ENCRYPTION_KEY` | yes | 64 hex characters (AES-256 key for custodial keys) |
| `QR_TOKEN_TTL_SECONDS` | no | 10 to 120, default 30 |
| `OTP_PROVIDER` | yes | `console` (not allowed in production), `demo` or `twilio` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | with `twilio` | Twilio Messages API credentials |
| `BOOTSTRAP_ADMIN_PHONES` | no | Phones that get the admin role on login |
| `CHAIN_RPC_URL`, `CHAIN_ID` | yes | RPC endpoint; 31337 locally, 80002 for Amoy |
| `CONTRACT_ADDRESS` | yes | Deployed `BlockSeatTicket` |
| `OPERATOR_PRIVATE_KEY` | yes | Key with `OPERATOR_ROLE`; pays gas |
| `GATE_PRIVATE_KEY` | no | Key with `GATE_ROLE`; defaults to the operator key |
| `BLOCK_EXPLORER_URL` | no | For transaction links, e.g. `https://amoy.polygonscan.com` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | yes | Razorpay test keys |
| `RAZORPAY_WEBHOOK_SECRET` | no | Enables `POST /webhooks/razorpay` (`payment.captured`). Not needed for purchases to complete |
| `SEAT_HOLD_MINUTES` | no | 2 to 30, default 10 |
| `RECONCILE_INTERVAL_SECONDS` | no | How often the reconciler looks for paid but unfulfilled orders and resales; default 60, 0 disables |
| `REDIS_URL` | no | Shared waiting room; in-memory when unset |
| `CAPTCHA_ENABLED`, `TURNSTILE_SECRET_KEY` | no | Cloudflare Turnstile on OTP requests |

Frontend (`frontend/.env`): `VITE_API_BASE_URL` (required for production builds; the build fails without it) and optional `VITE_TURNSTILE_SITE_KEY`.

Contracts (`blockchain/.env`): `AMOY_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `OPERATOR_ADDRESS`, `GATE_ADDRESS`, optional `POLYGONSCAN_API_KEY`.

## Testing

| Suite | Command | Tests | What it covers |
|---|---|---|---|
| Contract | `cd blockchain && npx hardhat test` | 56 | Cap enforcement at and above the limit, organizer-only policy changes, soulbound seats, `transferFrom` and both `safeTransferFrom` overloads blocked for every caller, approvals disabled, seller signatures (wrong signer, wrong price, replay, expiry, buyer-specific, revocation, ERC-1271), payment-reference reuse, wallet limits, double entry, role checks; plus 6 tests that run the backend's chain service against the deployed contract |
| Contract coverage | `npx hardhat coverage` | | 100% statements, functions and lines; 96.67% branches |
| Gas | `REPORT_GAS=true npx hardhat test` | | Writes `gas-report.txt` |
| API | `cd backend && npm test` | 91 | Jest + supertest on mongodb-memory-server with an in-memory chain that verifies the seller's EIP-712 signature and a fake Razorpay client under the real payment code |

The API tests are written to catch the problems found in the original code: the hard-coded OTP `111111` is rejected; codes are single-use, expire, and lock after 5 attempts; a forged payment signature or a wrong captured amount mints nothing; client-supplied prices and token ids are ignored; confirming twice and a webhook redelivery mint once; a paid order completes without any webhook when the browser never confirms, and a failed fulfilment is retried by the reconciler; a resale payment that loses the race for a listing is refunded; staff accounts never get an on-screen demo code; per-IP rate limits ignore spoofed `X-Forwarded-For` entries; non-resellable seats cannot be listed through the API; prices above the cap are refused before payment; `/gate/admit` needs the gate role; QR codes from a previous owner, expired or forged codes, and simultaneous double scans are rejected; the old debug and unauthenticated burn endpoints are gone. `npm run test:coverage` reports 80% line coverage for the API (the chain service is covered by the contract-side integration test instead).

CI runs all of this on every pull request, checks that the ABI committed in `backend/chain/` matches the compiled contract, and builds the frontend.

## Deployment

The live demo (see the top of this page) was deployed with these steps. None of them are automated.

1. **Contract on Polygon Amoy.** Create a new deployer wallet and fund it with Amoy POL from a faucet (testnet gas is not free; deployment uses about 3M gas plus two role grants). Create separate operator and gate wallets and fund the operator, which pays for every mint, resale and event. Then:
   ```bash
   cd blockchain
   # .env: AMOY_RPC_URL, DEPLOYER_PRIVATE_KEY, OPERATOR_ADDRESS, GATE_ADDRESS
   npx hardhat run scripts/deploy.js --network amoy      # writes deployments/amoy.json
   node scripts/verify-sourcify.js amoy    # free source verification on Sourcify, no API key
   npx hardhat verify --network amoy <address> <deployer address>   # optional Polygonscan verification, needs POLYGONSCAN_API_KEY
   ```
   The live contract cost about 0.22 POL to deploy at 72 gwei (2,957,755 gas), and `npm run seed` (three events) about 0.02 POL.
2. **Database.** Create a MongoDB Atlas cluster and database user; use its `mongodb+srv://` URI as `MONGO_URI`. Indexes are created on startup.
3. **API on Render.** Create a web service from `render.yaml` (root directory `backend`, health check `/ready`). Set every variable from the table: `CHAIN_ID=80002`, the Amoy RPC URL, the contract address, the operator and gate private keys, Razorpay test keys, freshly generated secrets, `CORS_ORIGINS` set to the frontend URL, and `OTP_PROVIDER` (`twilio` for real SMS, or `demo`, which the UI labels on every page). Run `npm run seed` once from a shell with the same environment if you want demo events, or create events from the Organizer page.
4. **Razorpay webhook (optional).** Purchases complete without it. To confirm them faster when a buyer closes the tab, add in the Razorpay dashboard (test mode) `https://<api-host>/webhooks/razorpay` for `payment.captured` and set `RAZORPAY_WEBHOOK_SECRET`.
5. **Frontend on Vercel.** Import the repository with **root directory `frontend`**, framework Vite, and set `VITE_API_BASE_URL` to the API URL. `frontend/vercel.json` rewrites routes to the SPA.

## Limitations

- **Payment is off-chain and operator-attested.** The contract checks the recorded price, not the money that moved (see [Trust model](#trust-model)). Seller payouts for resales are recorded but not disbursed; that would need Razorpay Route or an on-chain escrow.
- **Custodial wallets.** The server holds every user's key. There is no key export or self-custody flow yet, although the contract supports self-custodied owners.
- **Single-instance transaction sending.** Nonces are serialized per signer inside one process. Running several API instances against the same operator key would need a shared nonce manager or a job queue.
- **Chain and database are not atomic.** A mint can succeed and the process can crash before the database is updated. Retries are safe (the chain service checks on-chain state before resending and the contract rejects duplicates), and the reconciler retries paid orders and resales for 24 hours. Orders that still fail and failed refunds are listed at `GET /admin/orders/attention` for manual follow-up.
- **Token ids come from a MongoDB counter.** Reusing a contract with a fresh database would collide with existing token ids; deploy a new contract with a new database.
- **Demo OTP mode does not verify phone ownership.** It exists so a portfolio deployment can run without an SMS account and is labelled on every page. The Twilio adapter is unit-tested against a mocked HTTP API, not against a live Twilio account.
- **The demo operator wallet pays every mint, resale and burn.** Anyone can sign in and buy test tickets, so the testnet POL can be drained; top it up from an Amoy faucet. Production would add per-account purchase limits and separate funded keys.
- **Vercel tracks the old `main` branch for production.** The live frontend was deployed from `canonical-main` explicitly; set the project's production branch to `canonical-main` so pushes deploy automatically.
- **Rotating QR codes stop screenshots, not live sharing.** A holder could show their live screen to someone else; burn-on-entry still limits that to one entry.
- **Old data is not migrated.** Wallet keys use a new encryption format and seats live in their own collection, so this version starts from an empty database.
