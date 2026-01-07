"use-strict";

process.env.CRYPTO_FUND_EXCLUDED_ADDRESSES = "testExcludedAddress";

// x402 pay to address
process.env.X402_BASE_ADDRESS = "0xTestX402WalletAddress";

// Mocha configuration file
// Reference for options: https://github.com/mochajs/mocha/blob/master/example/config/.mocharc.js
module.exports = {
  extension: ["ts"],
  require: ["ts-node/register/transpile-only", "tests/testSetup.ts"],
  timeout: "7000",
  parallel: true,
  recursive: true,
};
