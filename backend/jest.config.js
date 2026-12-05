module.exports = {
  testEnvironment: "node",
  testMatch: ["**/tests/**/*.test.js"],
  setupFiles: ["<rootDir>/tests/env.js"],
  testTimeout: 30000,
  collectCoverageFrom: ["app.js", "config/**/*.js", "lib/**/*.js", "middleware/**/*.js", "routes/**/*.js", "services/**/*.js", "utils/**/*.js", "!services/chain.js"],
};
