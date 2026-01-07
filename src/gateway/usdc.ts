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
import { gatewayUrls } from "../constants";
import { ERC20Gateway } from "./erc20";

//  Known USDC contract addresses by network
const ethMainnetUsdcAddress = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const baseMainnetUsdcAddress = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const polygonMainnetUsdcAddress = "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359";

const ethSepoliaUsdcAddress = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const baseSepoliaUsdcAddress = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const polygonAmoyUsdcAddress = "0x41e94eb019c0762f9bfcf9fb1e58725bfb0e7582";

const usdcContractAddress =
  process.env.USDC_CONTRACT_ADDRESS ?? process.env.NODE_ENV === "prod"
    ? ethMainnetUsdcAddress
    : ethSepoliaUsdcAddress;
const baseUsdcContractAddress =
  process.env.BASE_USDC_CONTRACT_ADDRESS ?? process.env.NODE_ENV === "prod"
    ? baseMainnetUsdcAddress
    : baseSepoliaUsdcAddress;
const polygonUsdcContractAddress =
  process.env.POLYGON_USDC_CONTRACT_ADDRESS ?? process.env.NODE_ENV === "prod"
    ? polygonMainnetUsdcAddress
    : polygonAmoyUsdcAddress;

/**
 * Multi-chain USDC Gateway
 * Supports Ethereum, Base, and Polygon networks
 */
export class UsdcGateway extends ERC20Gateway {
  constructor({
    network = "ethereum",
    endpoint,
    ...params
  }: {
    network?: "ethereum" | "base" | "polygon";
    endpoint?: URL;
    paymentTxPollingWaitTimeMs?: number;
    pendingTxMaxAttempts?: number;
    minConfirmations?: number;
  } = {}) {
    const networkConfig = UsdcGateway.networks[network];
    if (!networkConfig) {
      throw new Error(`Unsupported USDC network: ${network}`);
    }

    super({
      tokenAddress: networkConfig.tokenAddress,
      endpoint: endpoint ?? networkConfig.endpoint,
      minConfirmations:
        params.minConfirmations ?? networkConfig.minConfirmations,
      ...params,
    });
  }

  static networks: Record<
    string,
    {
      tokenAddress: string;
      endpoint: URL;
      minConfirmations: number;
    }
  > = {
    ethereum: {
      tokenAddress: usdcContractAddress,
      endpoint: gatewayUrls.ethereum,
      minConfirmations: +(process.env.ETHEREUM_MIN_CONFIRMATIONS || 5),
    },
    base: {
      tokenAddress: baseUsdcContractAddress,
      endpoint: gatewayUrls["base-eth"],
      minConfirmations: +(process.env.BASE_ETH_MIN_CONFIRMATIONS || 5),
    },
    polygon: {
      tokenAddress: polygonUsdcContractAddress,
      endpoint: gatewayUrls["pol"],
      minConfirmations: +(process.env.MATIC_MIN_CONFIRMATIONS || 12),
    },
  };
}
