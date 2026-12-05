// Verifies a deployment on Sourcify (no API key needed), using the exact compiler input Hardhat
// recorded. hardhat-verify 2.x still calls Sourcify's removed v1 API, so this uses v2 directly.
//
//   npx hardhat compile && node scripts/verify-sourcify.js amoy
const fs = require("fs");
const path = require("path");

const SOURCIFY = "https://sourcify.dev/server";
const CONTRACT = "contracts/BlockSeatTicket.sol";

async function main() {
  const network = process.argv[2] || "amoy";
  const deployment = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", `${network}.json`), "utf8"));
  const buildInfoDir = path.join(__dirname, "..", "artifacts", "build-info");
  const buildInfo = fs
    .readdirSync(buildInfoDir)
    .map((file) => JSON.parse(fs.readFileSync(path.join(buildInfoDir, file), "utf8")))
    .find((info) => info.input.sources[CONTRACT]);
  if (!buildInfo) throw new Error("No build info for the contract; run `npx hardhat compile` first");

  const headers = { "Content-Type": "application/json", "User-Agent": "blockseat-verify-script" };
  const submit = await fetch(`${SOURCIFY}/v2/verify/${deployment.chainId}/${deployment.address}`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      stdJsonInput: buildInfo.input,
      compilerVersion: buildInfo.solcLongVersion,
      contractIdentifier: `${CONTRACT}:BlockSeatTicket`,
      creationTransactionHash: deployment.transactionHash,
    }),
  });
  const body = await submit.json();
  if (body.customCode === "already_verified") {
    console.log(`Already verified: https://repo.sourcify.dev/${deployment.chainId}/${deployment.address}`);
    return;
  }
  if (!submit.ok) throw new Error(`Sourcify rejected the request (${submit.status}): ${JSON.stringify(body)}`);

  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const job = await (await fetch(`${SOURCIFY}/v2/verify/${body.verificationId}`, { headers })).json();
    if (job.isJobCompleted) {
      if (job.error) throw new Error(`Verification failed: ${JSON.stringify(job.error)}`);
      console.log(`${deployment.address} on chain ${deployment.chainId}: ${job.contract.match}`);
      console.log(`https://repo.sourcify.dev/${deployment.chainId}/${deployment.address}`);
      return;
    }
  }
  throw new Error("Timed out waiting for Sourcify");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
