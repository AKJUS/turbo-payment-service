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

const baseARIOContractAddress = "0x138746adfA52909E5920def027f5a8dc1C7EfFb6";

export class BaseARIOGateway extends ERC20Gateway {
  constructor({
    endpoint = gatewayUrls["base-ario"],
    ...params
  }: {
    endpoint?: URL;
    paymentTxPollingWaitTimeMs?: number;
    pendingTxMaxAttempts?: number;
    minConfirmations?: number;
  } = {}) {
    super({
      tokenAddress: baseARIOContractAddress,
      endpoint,
      minConfirmations: +(process.env.BASE_ETH_MIN_CONFIRMATIONS || 5),
      ...params,
    });
  }
}
