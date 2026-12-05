// Deploys BlockSeatTicket, grants the backend its roles and records the deployment.
//
//   npx hardhat run scripts/deploy.js --network localhost
//   npx hardhat run scripts/deploy.js --network amoy
//
// On public networks OPERATOR_ADDRESS and GATE_ADDRESS are required; locally they default to the
// deployer so a fresh `npx hardhat node` works out of the box.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const LOCAL_NETWORKS = new Set(["hardhat", "localhost"]);

function roleHolder(name, fallback) {
  const value = process.env[name];
  if (value) {
    if (!hre.ethers.isAddress(value)) throw new Error(`${name} is not a valid address`);
    return hre.ethers.getAddress(value);
  }
  if (LOCAL_NETWORKS.has(hre.network.name)) return fallback;
  throw new Error(`${name} must be set when deploying to ${hre.network.name}`);
}

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const operator = roleHolder("OPERATOR_ADDRESS", deployer.address);
  const gate = roleHolder("GATE_ADDRESS", operator);

  console.log(`Deploying BlockSeatTicket to ${hre.network.name} from ${deployer.address}`);
  const factory = await hre.ethers.getContractFactory("BlockSeatTicket");
  const contract = await factory.deploy(deployer.address);
  const receipt = await contract.deploymentTransaction().wait();
  const address = await contract.getAddress();

  const grantOperator = await (await contract.grantRole(await contract.OPERATOR_ROLE(), operator)).wait();
  const grantGate = await (await contract.grantRole(await contract.GATE_ROLE(), gate)).wait();

  const { chainId } = await hre.ethers.provider.getNetwork();
  const record = {
    network: hre.network.name,
    chainId: Number(chainId),
    address,
    deploymentBlock: receipt.blockNumber,
    transactionHash: receipt.hash,
    admin: deployer.address,
    operator,
    gate,
    roleGrantTransactions: { operator: grantOperator.hash, gate: grantGate.hash },
    deployedAt: new Date().toISOString(),
  };

  const outDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${hre.network.name}.json`), `${JSON.stringify(record, null, 2)}\n`);

  console.log(JSON.stringify(record, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
