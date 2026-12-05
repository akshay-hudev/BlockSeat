require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config({ quiet: true });

const { AMOY_RPC_URL, DEPLOYER_PRIVATE_KEY, POLYGONSCAN_API_KEY, REPORT_GAS } = process.env;

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // OpenZeppelin 5.x uses MCOPY in some utilities; Polygon PoS and Amoy support Cancun opcodes.
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: {},
    localhost: { url: "http://127.0.0.1:8545" },
    ...(AMOY_RPC_URL && DEPLOYER_PRIVATE_KEY
      ? {
          amoy: {
            url: AMOY_RPC_URL,
            chainId: 80002,
            accounts: [DEPLOYER_PRIVATE_KEY],
          },
        }
      : {}),
  },
  etherscan: {
    apiKey: POLYGONSCAN_API_KEY || "",
  },
  gasReporter: {
    enabled: REPORT_GAS === "true",
    currency: "USD",
    noColors: true,
    outputFile: REPORT_GAS === "true" ? "gas-report.txt" : undefined,
    excludeContracts: ["MockERC1271Wallet"],
  },
};
