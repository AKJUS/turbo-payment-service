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
import { Next } from "koa";
import { PaymentPayload, PaymentRequirements } from "x402/types";

import { oneGiBInBytes } from "../constants";
import {
  Adjustment,
  PaymentAdjustment,
  UserAddress,
} from "../database/dbTypes";
import { PromoCodeError } from "../database/errors";
import { KoaContext } from "../server";
import { ByteCount, W, Winston } from "../types";
import { Payment } from "../types/payment";
import { parseQueryParams } from "../utils/parseQueryParams";

const sendX402PaymentRequiredResponse = (
  ctx: KoaContext,
  params: {
    paymentRequirements: Record<string, unknown>;
    message?: string;
    error?: string;
    payer?: string;
  }
) => {
  ctx.set("Cache-Control", "no-store");
  ctx.status = 402;
  ctx.body = {
    x402Version: 1,
    accepts: [params.paymentRequirements],
    error: params?.error || "Payment required",
    message: params?.message,
    payer: params?.payer,
  };
};

export async function x402TopUpHandler(ctx: KoaContext, next: Next) {
  const { paymentDatabase, pricingService, x402Service, logger } = ctx.state;

  // Parse query parameters for type and quantity
  const type = ctx.query.type as string;
  const qtyParam = ctx.query.qty as string;

  if (!type || !qtyParam) {
    ctx.response.status = 400;
    ctx.body = {
      error: "Missing required query parameters",
      usage: "Use ?type=bytes&qty=<number> or ?type=credits&qty=<number>",
    };
    return next();
  }

  if (!["bytes", "credits"].includes(type)) {
    ctx.response.status = 400;
    ctx.body = {
      error: "Invalid type parameter",
      usage: "Type must be 'bytes' or 'credits'",
    };
    return next();
  }

  const qty = parseInt(qtyParam, 10);
  if (!qty || qty <= 0) {
    ctx.response.status = 400;
    ctx.body = { error: "Invalid qty parameter. Must be a positive number." };
    return next();
  }

  if (qty > Number.MAX_SAFE_INTEGER) {
    ctx.response.status = 400;
    ctx.body = { error: "Quantity too large" };
    return next();
  }

  // parse out any promo codes if provided
  const promoCodes = parseQueryParams(ctx.query.promoCodes);

  try {
    let winstonCredits: Winston;
    let bytes: number;
    let priceWithAdjustments: {
      finalPrice: { winc: Winston };
      adjustments: Adjustment[];
    };

    if (type === "bytes") {
      // Calculate winston credits for the requested bytes
      bytes = qty;
      const bytesCount = ByteCount(bytes);
      priceWithAdjustments = await pricingService.getWCForBytes(bytesCount);
      const { finalPrice } = priceWithAdjustments;
      winstonCredits = finalPrice.winc;
    } else {
      // Calculate bytes that can be purchased with the requested credits
      winstonCredits = W(qty * 1e12); // Convert AR to winston
      // For credits mode, estimate bytes by getting price for 1 GiB and calculating ratio
      const oneGiBPrice = await pricingService.getWCForBytes(
        ByteCount(+oneGiBInBytes)
      );
      const estimatedBytes = Math.floor(
        (qty * +oneGiBInBytes) / +oneGiBPrice.finalPrice.winc
      );
      const estimatedGiB = estimatedBytes / +oneGiBInBytes;
      bytes = Math.max(1, estimatedBytes); // Ensure at least 1 byte
      priceWithAdjustments = {
        finalPrice: { winc: winstonCredits },
        // adjustment is a portion of the byte-based adjustments
        adjustments: oneGiBPrice.adjustments.map((adj) => ({
          ...adj,
          adjustmentAmount: adj.adjustmentAmount.times(estimatedGiB),
        })),
      };
    }

    // Calculate USD price for winston credits
    const usdPriceForOneAR = await pricingService.getFiatPriceForOneAR("usd");
    const arAmount = +winstonCredits / 1e12;
    const usdPrice = arAmount * usdPriceForOneAR;

    logger.debug("Calculated price for x402 top-up", {
      type,
      winstonCredits: winstonCredits.toString(),
      priceWithAdjustments,
      usdPrice,
    });

    const paymentRequirements: PaymentRequirements =
      x402Service.calculateRequirements({
        winstonCredits,
        usdPrice,
        resourceUrl: `${ctx.protocol}://${ctx.host}${ctx.path}`,
      });

    logger.info("Generated x402 payment requirements", {
      paymentRequirements,
    });

    // Parse the x402 payment header to get payment payload
    const x402Header = ctx.headers["x-payment"] as string | undefined;
    if (!x402Header) {
      sendX402PaymentRequiredResponse(ctx, {
        paymentRequirements,
        error: "X-PAYMENT header required",
      });
      return next();
    }

    let paymentPayload: PaymentPayload;
    let payerAddress: UserAddress;
    try {
      // X402 headers are base64 encoded JSON
      const decodedHeader = Buffer.from(x402Header, "base64").toString("utf-8");
      paymentPayload = JSON.parse(decodedHeader) as PaymentPayload;

      if (!("authorization" in paymentPayload.payload)) {
        throw new Error("Missing authorization in payment payload");
      }
      payerAddress = paymentPayload.payload.authorization.from;
    } catch (error) {
      sendX402PaymentRequiredResponse(ctx, {
        paymentRequirements,
        error: "Invalid X-Payment header format",
      });
      return next();
    }

    logger.info("Received x402 payment payload", {
      payerAddress,
      paymentPayload,
    });

    // Recompute the payment requirements with promo codes now that we have the payer address
    // Promo codes reduce the USDC amount charged while giving the same requested winc
    let discountedPaymentRequirements = paymentRequirements;
    const usdPriceInCents = Math.round(usdPrice * 100);
    let discountedUsdPriceInCents = usdPriceInCents;

    if (promoCodes.length > 0) {
      try {
        const payment = new Payment({
          amount: usdPriceInCents,
          type: "usd",
        });

        const wincForPaymentResponse = await pricingService.getWCForPayment({
          payment,
          promoCodes,
          userAddress: payerAddress,
        });

        // Get the discounted payment amount (actualPaymentAmount reflects promo discount)
        discountedUsdPriceInCents = wincForPaymentResponse.actualPaymentAmount;
        const discountedUsdPrice = discountedUsdPriceInCents / 100;

        // Update adjustments with promo code adjustments
        priceWithAdjustments = {
          finalPrice: { winc: winstonCredits }, // Keep original requested winc
          adjustments: wincForPaymentResponse.adjustments,
        };

        // Recalculate payment requirements with discounted price
        discountedPaymentRequirements = x402Service.calculateRequirements({
          winstonCredits,
          usdPrice: discountedUsdPrice,
          resourceUrl: `${ctx.protocol}://${ctx.host}${ctx.path}`,
        });

        logger.info("Applied promo codes to x402 top-up (discounted payment)", {
          promoCodes,
          payerAddress,
          originalUsdPrice: usdPrice,
          discountedUsdPrice,
          winstonCredits: winstonCredits.toString(),
          adjustments: wincForPaymentResponse.adjustments,
        });
      } catch (error) {
        if (error instanceof PromoCodeError) {
          logger.warn("Failed to apply promo code to x402 payment", {
            promoCodes,
            payerAddress,
            error: error.message,
          });
          sendX402PaymentRequiredResponse(ctx, {
            paymentRequirements,
            error: error.message,
            payer: payerAddress,
          });
          return next();
        }
        throw error;
      }
    }

    // Use the x402 facilitator to verify the payment against the (possibly discounted) requirements
    const verifyResponse = await x402Service.verifyPayment(
      paymentPayload,
      discountedPaymentRequirements
    );

    if (!verifyResponse.isValid) {
      logger.warn("Invalid x402 payment", {
        reason: verifyResponse.invalidReason,
        payerAddress,
      });
      sendX402PaymentRequiredResponse(ctx, {
        paymentRequirements,
        error: verifyResponse.invalidReason || "Invalid payment",
        payer: verifyResponse.payerAddress,
      });
      return next();
    }

    // Settle the payment (transfer funds) using the discounted requirements
    const settleResponse = await x402Service.settlePayment(
      paymentPayload,
      discountedPaymentRequirements
    );

    if (!settleResponse.success || !settleResponse.transaction) {
      logger.error("Failed to settle x402 payment", {
        reason: settleResponse.errorReason,
      });
      sendX402PaymentRequiredResponse(ctx, {
        paymentRequirements: discountedPaymentRequirements,
        error: settleResponse.errorReason || "Payment settlement failed",
        payer: verifyResponse.payerAddress,
      });
      return next();
    }

    const transactionHash = settleResponse.transaction;

    // Credit the user's account and create payment receipt atomically
    // This creates: credited_payment_transaction, payment_adjustment, and payment_receipt records
    const adjustments: PaymentAdjustment[] =
      priceWithAdjustments.adjustments.map((adj) => ({
        ...adj,
        currencyType: "base-usdc",
      }));

    await paymentDatabase.createNewX402CreditedTransaction({
      transactionId: transactionHash,
      destinationAddress: payerAddress,
      // TODO: destinationAddressType should be dynamic if we accept multiple tokens via x402
      destinationAddressType: "base-usdc",
      // TODO: tokenType should be dynamic if we accept multiple tokens via x402
      tokenType: "base-usdc",
      transactionQuantity: new BigNumber(verifyResponse.usdcAmount || 0),
      winstonCreditAmount: winstonCredits,
      adjustments,
      usdEquivalent: +(verifyResponse.usdcAmount || 0) / 1e6,
      paymentAmount: discountedUsdPriceInCents,
      quotedPaymentAmount: usdPriceInCents,
      currencyType: "usd",
    });

    // Get the new balance
    const balanceResult = await paymentDatabase.getBalance(payerAddress);
    const newBalance = balanceResult.winc;

    logger.info("Successfully processed x402 top-up", {
      payerAddress,
      type,
      requestedQty: qty,
      bytes,
      winstonCredits: winstonCredits.toString(),
      newBalance: newBalance.toString(),
      transactionHash,
    });

    ctx.response.status = 200;
    ctx.body = {
      winc: winstonCredits.toString(),
      newBalance: newBalance.toString(),
      transaction: transactionHash,
      network: settleResponse.network,
      payerAddress,
      payToAddress: discountedPaymentRequirements.payTo,
      usdcAmount: verifyResponse.usdcAmount,
      adjustments,
    };
  } catch (error) {
    logger.error("Failed to process x402 top-up", error);
    ctx.response.status = 500;
    ctx.body = { error: "Failed to process payment" };
  }

  return next();
}
