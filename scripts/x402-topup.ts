/**
 * Copyright (C) 2022-2024 Permanent Data Solutions, Inc. All Rights Reserved.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { wrapFetchWithPayment } from "x402-fetch";

/* eslint-disable no-console */

const credits = process.argv.includes("--credits")
  ? parseInt(process.argv[process.argv.indexOf("--credits") + 1], 10)
  : 1;

const topupUrl = process.argv.includes("--url")
  ? process.argv[process.argv.indexOf("--url") + 1]
  : "http://localhost:3000/x402/top-up";

const evmPrivateKey = process.argv.includes("--private-key")
  ? process.argv[process.argv.indexOf("--private-key") + 1]
  : undefined;

const promoCodes = process.argv.includes("--promo-code")
  ? process.argv[process.argv.indexOf("--promo-code") + 1]
  : undefined;

async function x402TopUp() {
  if (evmPrivateKey === undefined) {
    console.error(
      "Please provide an EVM private key using --private-key <privateKey>"
    );
    process.exit(1);
  }

  // Create a wallet client
  const account = privateKeyToAccount(evmPrivateKey as `0x${string}`);
  const client = createWalletClient({
    account,
    transport: http(),
    chain: baseSepolia,
  });

  // Wrap the fetch function with payment handling
  const fetchWithPay = wrapFetchWithPayment(
    fetch,
    client,
    BigInt(10_000_000) // 10 USDC in base units (6 decimals
  );
  // Build the URL with optional promo code
  const url = new URL(`${topupUrl}?type=credits&qty=${credits}`);
  if (promoCodes) {
    url.searchParams.set("promoCodes", promoCodes);
  }

  // Make a request that may require payment
  const response = await fetchWithPay(url.toString(), {
    method: "GET",
  });

  console.log("Response status:", response.status);
  console.log("Response data:", await response.json());
}

x402TopUp().catch((error: any) => {
  console.error("Error topping up wallet via x402:", error);
});
