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
import { createFacilitatorConfig } from "@coinbase/x402";
import cors from "@koa/cors";
import Koa, { DefaultState, Next, ParameterizedContext } from "koa";
import jwt from "koa-jwt";
import Stripe from "stripe";
import { Logger } from "winston";

import { Architecture } from "./architecture";
import {
  TEST_PRIVATE_ROUTE_SECRET,
  defaultPort,
  isGiftingEnabled,
  migrateOnStartup,
} from "./constants";
import { PostgresDatabase } from "./database/postgres";
import { MandrillEmailProvider } from "./emailProvider";
import {
  ArweaveGateway,
  EthereumGateway,
  GatewayMap,
  KyveGateway,
  MaticGateway,
  SolanaGateway,
} from "./gateway";
import { ARIOGateway } from "./gateway/ario";
import { BaseARIOGateway } from "./gateway/base-ario";
import { BaseEthGateway } from "./gateway/base-eth";
import { UsdcGateway } from "./gateway/usdc";
import logger from "./logger";
import { MetricRegistry } from "./metricRegistry";
import { architectureMiddleware, loggerMiddleware } from "./middleware";
import { TurboPricingService } from "./pricing/pricing";
import router from "./router";
import { JWKInterface } from "./types/jwkTypes";
import { loadSecretsToEnv } from "./utils/loadSecretsToEnv";
import { CompositeX402Service, X402Service } from "./x402";

type KoaState = DefaultState &
  Architecture & { logger: Logger; rawBody?: Buffer };
export type KoaContext = ParameterizedContext<KoaState>;

logger.info(`Starting server with node environment ${process.env.NODE_ENV}...`);

process.on("uncaughtException", (error) => {
  MetricRegistry.uncaughtExceptionCounter.inc();
  logger.error("Uncaught exception:", error);
});

process.on("SIGTERM", () => {
  logger.info("SIGTERM received, exiting...");
  process.exit(0);
});

process.on("SIGINT", () => {
  logger.info("SIGINT received, exiting...");
  process.exit(0);
});

export const defaultGateways: (jwk: JWKInterface | undefined) => GatewayMap = (
  jwk
) => ({
  arweave: new ArweaveGateway(),
  ario: new ARIOGateway({
    jwk,
  }),
  ethereum: new EthereumGateway(),
  solana: new SolanaGateway(),
  ed25519: new SolanaGateway(),
  kyve: new KyveGateway(),
  matic: new MaticGateway(),
  pol: new MaticGateway(),
  "base-eth": new BaseEthGateway(),
  "base-usdc": new UsdcGateway({ network: "base" }),
  "base-ario": new BaseARIOGateway(),
  "polygon-usdc": new UsdcGateway({ network: "polygon" }),
  usdc: new UsdcGateway({ network: "ethereum" }),
});

export async function createServer(
  arch: Partial<Architecture>,
  port: number = defaultPort
) {
  const app = new Koa();

  await loadSecretsToEnv();
  const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
  const MANDRILL_API_KEY = process.env.MANDRILL_API_KEY;
  const sharedSecret =
    process.env.PRIVATE_ROUTE_SECRET ?? TEST_PRIVATE_ROUTE_SECRET;

  if (!sharedSecret) {
    throw new Error("Shared secret not set");
  }
  if (!STRIPE_SECRET_KEY) {
    throw new Error("Stripe secret key or webhook secret not set");
  }

  app.use(loggerMiddleware);

  app.use(cors({ allowMethods: ["GET", "POST"] }));
  // NOTE: Middleware that use the JWT must handle ctx.state.user being undefined and throw
  // an error if the user is not authenticated
  app.use(jwt({ secret: sharedSecret, passthrough: true }));

  const pricingService = arch.pricingService ?? new TurboPricingService();
  const paymentDatabase =
    arch.paymentDatabase ?? new PostgresDatabase({ migrate: migrateOnStartup });
  const stripe =
    arch.stripe ?? new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2023-10-16" });

  const jwk: JWKInterface =
    process.env.ARIO_SIGNING_JWK !== undefined
      ? JSON.parse(process.env.ARIO_SIGNING_JWK)
      : undefined;
  const gatewayMap: GatewayMap = arch.gatewayMap ?? defaultGateways(jwk);

  // x402 facilitator setup
  const x402Facilitators: X402Service[] = [];
  if (process.env.CDP_API_KEY && process.env.CDP_API_SECRET) {
    x402Facilitators.push(
      new X402Service({
        facilitatorConfig: createFacilitatorConfig(
          process.env.CDP_API_KEY,
          process.env.CDP_API_SECRET
        ),
        logger,
        network: process.env.X402_NETWORK as "base" | "base-sepolia",
        payToAddress: process.env.X402_BASE_ADDRESS,
        settlementTimeoutMs: 2 * 60 * 1000,
      })
    );
  }

  const customFacilitatorUrls: `${string}://${string}`[] =
    (process.env.X402_FACILITATOR_URLS?.split(
      ","
    ) as `${string}://${string}`[]) || [];

  if (customFacilitatorUrls.length >= 1) {
    // add any other facilitators after coinbase
    for (const url of customFacilitatorUrls) {
      x402Facilitators.push(
        new X402Service({
          facilitatorConfig: {
            url,
          },
          logger,
          network: process.env.X402_NETWORK as "base" | "base-sepolia",
          payToAddress: process.env.X402_BASE_ADDRESS,
          settlementTimeoutMs: 2 * 60 * 1000,
        })
      );
    }
  }

  const x402Service =
    arch.x402Service ??
    new CompositeX402Service({
      facilitators: x402Facilitators,
    });

  const emailProvider = (() => {
    if (!isGiftingEnabled) {
      return undefined;
    }
    if (arch.emailProvider) {
      return arch.emailProvider;
    }
    if (!MANDRILL_API_KEY) {
      throw new Error(
        "MANDRILL_API_KEY environment variable is not set! Please set the key and restart the server or set GIFTING_ENABLED=false to disable gifting by email on top ups flow."
      );
    }
    return new MandrillEmailProvider(MANDRILL_API_KEY, logger);
  })();
  app.use((ctx: KoaContext, next: Next) =>
    architectureMiddleware(ctx, next, {
      pricingService,
      paymentDatabase,
      stripe,
      emailProvider,
      gatewayMap,
      x402Service,
    })
  );

  app.use(router.routes());

  const server = app.listen(port);
  server.keepAliveTimeout = 120_000; // intentionally longer than the ALB timeout
  server.headersTimeout = 125_000; // must be larger than keepAliveTimeout to prevent socket hang ups
  server.requestTimeout = 120_000; // no requests should take longer than 2 minutes

  logger.info(`Listening on port ${port}...`);
  return server;
}
