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
import { Logger } from "winston";
import { processPriceToAtomicAmount } from "x402/shared";
import {
  FacilitatorConfig,
  PaymentPayload,
  PaymentRequirements,
  settleResponseHeader,
} from "x402/types";
import { useFacilitator } from "x402/verify";

import defaultLogger from "./logger";
import { Winston } from "./types";

/**
 * Result of payment verification
 */
export interface PaymentVerificationResult {
  /** Whether the payment is valid */
  isValid: boolean;
  /** Reason for invalid payment, if any */
  invalidReason?: string;
  /** Payer address */
  payerAddress?: string;
  /** USDC amount paid */
  usdcAmount?: string;
}

/**
 * Result of payment settlement
 */
export interface PaymentSettlementResult {
  /** Whether settlement succeeded */
  success: boolean;
  /** Error reason if settlement failed */
  errorReason?: string;
  /** Settlement response header value */
  responseHeader?: string;
  /** Transaction of the settlement, if available */
  transaction?: string;
  /** Network of the settlement, if available */
  network: string;
}

export interface X402Facilitator {
  verifyPayment: (
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements
  ) => Promise<PaymentVerificationResult>;
  settlePayment: (
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements
  ) => Promise<PaymentSettlementResult>;
  calculateRequirements: (params: {
    winstonCredits: Winston;
    usdPrice: number;
    resourceUrl: string;
  }) => PaymentRequirements;
}

// Recommended facilitator URLs:
// https://x402.org/facilitator -> official Coinbase facilitator for testnet (base-sepolia)
// https://facilitator.x402.rs -> experimental facilitator, works for both base and base-sepolia without CDP API keys
// https://open.x402.host -> community-run facilitator for mainnet (base, ethereum-mainnet, polygon-mainnet)
// https://facilitator.mogami.tech/ -> community-run facilitator for testnet (base-sepolia, goerli, polygon-mumbai)
// For mainnet: requires CDP API keys (see @coinbase/x402 package)
// https://api.cdp.coinbase.com/platform/v2/x402 -> official Coinbase facilitator for mainnet (requires CDP API keys)
// Prod must fulfill CDP_API_KEY_ID and CDP_API_SECRET_ID environment variables
export class X402Service implements X402Facilitator {
  private facilitator: ReturnType<typeof useFacilitator>;
  private settlementTimeoutMs: number;
  private logger: Logger;
  private network: "base" | "base-sepolia";
  private payToAddress: string;

  constructor({
    facilitatorConfig = {
      url: "https://x402.org/facilitator",
    },
    network = (process.env.X402_NETWORK || "base-sepolia") as
      | "base"
      | "base-sepolia",
    payToAddress = process.env.X402_BASE_ADDRESS || "",
    settlementTimeoutMs = 60_000, // default 60 seconds
    logger = defaultLogger,
  }: {
    facilitatorConfig?: FacilitatorConfig;
    network?: "base" | "base-sepolia";
    payToAddress?: string;
    settlementTimeoutMs?: number;
    logger?: Logger;
  } = {}) {
    this.logger = logger.child({ service: "X402Service" });
    this.facilitator = useFacilitator(facilitatorConfig);
    this.payToAddress = payToAddress;
    this.settlementTimeoutMs = settlementTimeoutMs;
    this.network = network;
  }

  public extractPaymentPayload(
    paymentHeader: string
  ): PaymentPayload | undefined {
    try {
      const paymentPayload: PaymentPayload = JSON.parse(
        Buffer.from(paymentHeader, "base64").toString("utf-8")
      );
      return paymentPayload;
    } catch (error) {
      this.logger.error("Failed to extract x402 payment payload", { error });
      return undefined;
    }
  }

  // TODO we may want to set a minimum price
  public formatPrice(usdPrice: number): `$${string}` {
    return `$${usdPrice.toFixed(6)}`; // Format to 6 decimal places
  }

  /**
   * Calculate payment requirements based on content context
   */
  public calculateRequirements({
    winstonCredits,
    usdPrice,
    resourceUrl,
  }: {
    winstonCredits: Winston;
    usdPrice: number;
    resourceUrl: string;
  }): PaymentRequirements {
    const price = this.formatPrice(usdPrice);
    const atomicAssetPrice = processPriceToAtomicAmount(price, this.network);

    if ("error" in atomicAssetPrice) {
      throw new Error(`Invalid price format: ${price}`);
    }

    return {
      scheme: "exact" as const,
      description: `Purchase ${(+winstonCredits / 1e12).toString()} credits`,
      network: this.network,
      maxAmountRequired: atomicAssetPrice.maxAmountRequired,
      payTo: this.payToAddress,
      asset: atomicAssetPrice.asset.address,
      resource: resourceUrl,
      mimeType: "application/json",
      maxTimeoutSeconds: 300, // 5 minutes
      extra:
        "eip712" in atomicAssetPrice.asset
          ? atomicAssetPrice.asset.eip712
          : undefined,
    };
  }

  /**
   * Verify a payment payload against requirements
   */
  public async verifyPayment(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<PaymentVerificationResult> {
    // Validate that the payment payload matches our requirements
    if (paymentPayload.scheme !== requirements.scheme) {
      return {
        isValid: false,
        invalidReason: "Payment scheme mismatch",
      };
    }

    if (paymentPayload.network !== requirements.network) {
      return {
        isValid: false,
        invalidReason: "Payment network mismatch",
      };
    }

    try {
      // Verify the payment using facilitator
      const verifyResponse = await this.facilitator.verify(
        paymentPayload,
        requirements
      );

      this.logger.debug("Payment verification response", {
        verifyResponse,
      });

      // isValid indicates the payment is unique and has not been settled on chain yet
      if (!verifyResponse.isValid) {
        return {
          isValid: false,
          invalidReason: verifyResponse.invalidReason || "Invalid payment",
          payerAddress: verifyResponse.payer,
        };
      }

      return {
        isValid: true,
        payerAddress: verifyResponse.payer,
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-expect-error the type always includes payload.authorization.value when isValid is true
        usdcAmount: paymentPayload.payload.authorization.value,
      };
    } catch (error: any) {
      this.logger.error("Payment verification error", {
        error: error.message,
      });
      return {
        isValid: false,
        invalidReason: error.message || "Payment verification failed",
      };
    }
  }

  /**
   * Settle a verified payment
   */
  public async settlePayment(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<PaymentSettlementResult> {
    try {
      this.logger.debug("Settling payment", {
        paymentPayload,
        requirements,
      });

      // Wrap settlement with timeout to prevent indefinite hanging
      const settlementResult = await Promise.race([
        this.facilitator.settle(paymentPayload, requirements),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Settlement timeout")),
            this.settlementTimeoutMs
          )
        ),
      ]);

      const settlementResultHeader = settleResponseHeader(settlementResult);

      this.logger.debug("Payment settlement result", {
        settlementResult,
      });

      if (!settlementResult.success) {
        return {
          success: false,
          errorReason: settlementResult.errorReason,
          responseHeader: settlementResultHeader,
          transaction: settlementResult.transaction,
          network: settlementResult.network,
        };
      }

      return {
        success: true,
        responseHeader: settlementResultHeader,
        transaction: settlementResult.transaction,
        network: settlementResult.network,
      };
    } catch (error: any) {
      this.logger.error("Payment settlement error", {
        error: error.message,
        stack: error.stack,
      });
      return {
        success: false,
        errorReason: error.message ?? "settlement_error",
        network: this.network,
      };
    }
  }
}

export class CompositeX402Service implements X402Facilitator {
  private facilitators: X402Service[];
  private logger: Logger;

  constructor({
    facilitators = [],
    logger = defaultLogger,
  }: {
    facilitators?: X402Service[];
    logger?: Logger;
  } = {}) {
    this.logger = logger.child({ service: "CompositeX402Service" });
    this.facilitators = facilitators?.length
      ? facilitators
      : [new X402Service()]; // default to one facilitator
    if (this.facilitators.length === 0) {
      throw new Error("At least one X402Service must be provided");
    }
  }

  public extractPaymentPayload(
    paymentHeader: string
  ): PaymentPayload | undefined {
    return this.facilitators[0].extractPaymentPayload(paymentHeader);
  }

  public formatPrice(usdPrice: number): `$${string}` {
    return this.facilitators[0].formatPrice(usdPrice);
  }

  public calculateRequirements({
    winstonCredits,
    usdPrice,
    resourceUrl,
  }: {
    winstonCredits: Winston;
    usdPrice: number;
    resourceUrl: string;
  }): PaymentRequirements {
    return this.facilitators[0].calculateRequirements({
      winstonCredits,
      usdPrice,
      resourceUrl,
    });
  }

  public async verifyPayment(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<PaymentVerificationResult> {
    const errors: string[] = [];

    for (let i = 0; i < this.facilitators.length; i++) {
      const service = this.facilitators[i];
      try {
        this.logger.debug(`Attempting verification with facilitator ${i + 1}`);
        const result = await service.verifyPayment(
          paymentPayload,
          requirements
        );

        if (result.isValid) {
          this.logger.info(
            `Payment verified successfully with facilitator ${i + 1}`
          );
          return result;
        }

        errors.push(
          `Facilitator ${i + 1}: ${result.invalidReason || "Invalid"}`
        );
      } catch (error: any) {
        const errorMessage = error.message || "Unknown error";
        errors.push(`Facilitator ${i + 1}: ${errorMessage}`);
        this.logger.warn(
          `Verification failed with facilitator ${i + 1}: ${errorMessage}`
        );
      }
    }

    return {
      isValid: false,
      invalidReason: `All facilitators failed: ${errors.join("; ")}`,
    };
  }

  public async settlePayment(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<PaymentSettlementResult> {
    const errors: string[] = [];

    for (let i = 0; i < this.facilitators.length; i++) {
      const service = this.facilitators[i];
      try {
        this.logger.debug(`Attempting settlement with service ${i + 1}`);
        const result = await service.settlePayment(
          paymentPayload,
          requirements
        );

        if (result.success) {
          this.logger.info(
            `Payment settled successfully with service ${i + 1}`
          );
          return result;
        }

        errors.push(`Service ${i + 1}: ${result.errorReason || "Failed"}`);
      } catch (error: any) {
        const errorMessage = error.message || "Unknown error";
        errors.push(`Service ${i + 1}: ${errorMessage}`);
        this.logger.warn(
          `Settlement failed with service ${i + 1}: ${errorMessage}`
        );
      }
    }

    return {
      success: false,
      errorReason: `All services failed: ${errors.join("; ")}`,
      network: requirements.network,
    };
  }
}
