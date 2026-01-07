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
import BigNumber from "bignumber.js";
import { ethers } from "ethers";

import { PaymentTransactionNotFound } from "../database/errors";
import logger from "../logger";
import { EthereumGateway } from "./ethereum";
import { TransactionInfo, turboCreditDestinationAddressRegex } from "./gateway";

const ERC20_ABI = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
];

/**
 * Generic ERC20 Gateway — decodes ERC20 Transfer logs
 */
export class ERC20Gateway extends EthereumGateway {
  protected tokenAddress: string;
  protected contract: ethers.Contract;

  constructor({
    tokenAddress,
    endpoint,
    ...params
  }: {
    tokenAddress: string;
    endpoint?: URL;
    paymentTxPollingWaitTimeMs?: number;
    pendingTxMaxAttempts?: number;
    minConfirmations?: number;
  }) {
    super({ endpoint, ...params });
    this.tokenAddress = tokenAddress;
    this.contract = new ethers.Contract(tokenAddress, ERC20_ABI, this.provider);
  }

  public async getTransaction(transactionId: string): Promise<TransactionInfo> {
    return this.pollGatewayForTx(async () => {
      logger.debug("Fetching ERC20 transaction...", { transactionId });
      const tx = await this.provider.getTransaction(transactionId);
      if (!tx) throw new PaymentTransactionNotFound(transactionId);

      const receipt = await this.provider.getTransactionReceipt(transactionId);
      if (!receipt) throw new PaymentTransactionNotFound(transactionId);

      // Find first valid Transfer log for this token contract
      const transferEvent = receipt.logs
        .map((log) => {
          try {
            return this.contract.interface.parseLog(log);
          } catch {
            return null;
          }
        })
        .find((parsed) => parsed && parsed.name === "Transfer");

      if (!transferEvent) {
        throw new PaymentTransactionNotFound(
          `${transactionId} (no ERC20 Transfer event found)`
        );
      }

      // --- Extract memo data if present ---
      let turboCreditDestinationAddress: string | undefined;

      try {
        const inputData = tx.data; // full input of the call
        // ERC20 transfer selector = first 4 bytes (8 hex chars after 0x)
        // Then 64 bytes per arg = 128 hex chars
        const baseLength = 8 + 64 + 64; // = 136
        const memoHex =
          inputData.length > 2 + baseLength
            ? "0x" + inputData.slice(2 + baseLength)
            : undefined;

        if (memoHex && memoHex.length > 2) {
          const decoded = Buffer.from(memoHex.slice(2), "hex").toString("utf8");
          // Example: "turboCreditDestinationAddress=jaxl_dxqJ00gEgQazGASFXVRvO4h-Q0_vnaLtuOUoWU"
          const match = decoded.match(turboCreditDestinationAddressRegex);
          turboCreditDestinationAddress = match ? match[1] : undefined;
        }
      } catch (err) {
        logger.warn("Failed to decode memo data", { err });
      }

      const { from, to, value } = transferEvent.args;

      return {
        transactionQuantity: new BigNumber(value.toString()),
        transactionSenderAddress: from,
        transactionRecipientAddress: to,
        turboCreditDestinationAddress,
      };
    }, transactionId);
  }
}
