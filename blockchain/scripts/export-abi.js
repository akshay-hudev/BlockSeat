// Copies the compiled ABI into the backend so both sides always agree on the interface.
// CI runs this and fails if the committed file is out of date.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  await hre.run("compile", { quiet: true });
  const artifact = await hre.artifacts.readArtifact("BlockSeatTicket");
  const target = path.join(__dirname, "..", "..", "backend", "chain", "BlockSeatTicket.abi.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(artifact.abi, null, 2)}\n`);
  console.log(`ABI written to ${path.relative(process.cwd(), target)}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
