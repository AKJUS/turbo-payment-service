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

import { gatewayUrls } from "../constants";
import { RetryHttpClient, createRetryHttpClient } from "../httpClient";
import logger from "../logger";
import { TransactionId } from "../types";
import {
  Gateway,
  GatewayParams,
  TransactionInfo,
  TransactionStatus,
  turboCreditDestinationAddressGqlTagName,
} from "./gateway";

export type ArweaveTransactionResponse = {
  owner: string;
  target: string;
  quantity: string;
};

export interface ArweaveTransactionStatusResponse {
  block_height: number;
  block_indep_hash: string;
  number_of_confirmations: number;
}

type ArweaveGatewayParams = GatewayParams & {
  httpClient?: RetryHttpClient;
};

export class ArweaveGateway extends Gateway {
  public endpoint: URL;
  private httpClient: RetryHttpClient;
  constructor({
    endpoint = gatewayUrls.arweave,
    httpClient = createRetryHttpClient({}),
    pendingTxMaxAttempts,
    paymentTxPollingWaitTimeMs,
    minConfirmations = +(process.env.ARWEAVE_MIN_CONFIRMATIONS || 18),
  }: ArweaveGatewayParams = {}) {
    super({
      pendingTxMaxAttempts,
      paymentTxPollingWaitTimeMs,
      minConfirmations,
    });
    this.endpoint = endpoint;
    this.httpClient = httpClient;
  }

  public async getTransactionStatus(
    transactionId: TransactionId
  ): Promise<TransactionStatus> {
    logger.debug("Getting transaction status...", { transactionId });
    const statusResponse =
      await this.httpClient.get<ArweaveTransactionStatusResponse>(
        `${this.endpoint}tx/${transactionId}/status`
      );

    if (statusResponse.status === 404) {
      logger.debug("Transaction not found...", { transactionId });
      return { status: "not found" };
    }

    if (
      statusResponse?.data?.number_of_confirmations >= this.minConfirmations
    ) {
      return {
        status: "confirmed",
        blockHeight: statusResponse.data.block_height,
      };
    }

    return { status: "pending" };
  }

  public async getTransaction(
    transactionId: TransactionId
  ): Promise<TransactionInfo> {
    return this.pollGatewayForTx(
      () => this.getTxFromGql(transactionId),
      transactionId
    );
  }

  private async getTxFromGql(
    transactionId: TransactionId
  ): Promise<TransactionInfo | undefined> {
    const gqlQuery = `
    query {
      transaction(id: "${transactionId}") {
        recipient
        owner {
          address
        }
        quantity {
          winston
        }
        tags {
          name
          value
        }
      }
    }
  `;

    const response = await this.httpClient.post(`${this.endpoint}graphql`, {
      query: gqlQuery,
    });

    const transaction = response?.data?.data?.transaction;

    if (!transaction) {
      return undefined;
    }

    const turboCreditDestinationAddressTag = transaction.tags.find(
      (tag: { name: string; value: string }) =>
        tag.name === turboCreditDestinationAddressGqlTagName
    );
    const turboCreditDestinationAddress = turboCreditDestinationAddressTag
      ? turboCreditDestinationAddressTag.value
      : undefined;

    if (turboCreditDestinationAddressTag) {
      logger.info(
        `Found ${turboCreditDestinationAddressGqlTagName} tag in Arweave Transaction: ${turboCreditDestinationAddress}`,
        { transactionId }
      );
    }

    return {
      transactionSenderAddress: transaction.owner.address,
      transactionQuantity: BigNumber(transaction.quantity.winston),
      transactionRecipientAddress: transaction.recipient,
      turboCreditDestinationAddress,
    };
  }
}
