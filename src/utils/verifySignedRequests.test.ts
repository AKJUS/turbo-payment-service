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
import { SignatureConfig } from "@dha-team/arbundles";
import { Keypair } from "@solana/web3.js";
import { JWKInterface } from "arweave/node/lib/wallet";
import { expect } from "chai";
import { ParsedUrlQuery } from "querystring";

import { stubArweaveUserAddress } from "../../tests/dbTestHelper";
import { signArweaveData } from "../../tests/helpers/signData";
import { stubTxId1 } from "../../tests/helpers/stubs";
import {
  testArweaveWallet,
  testEthereumWallet,
  testSolanaWallet,
} from "../../tests/helpers/testHelpers";
import { toB64Url } from "./base64";
import {
  signEthereumData,
  signSolanaData,
  verifyArweaveSignature,
  verifyEthereumSignature,
  verifySigAndGetNativeAddress,
  verifySolanaSignature,
} from "./verifySignedRequests";

describe("verifyArweaveSignature", () => {
  const wallet: JWKInterface = testArweaveWallet;

  it("should pass for a valid signature without query parameters", async () => {
    const nonce =
      "should pass for a valid signature without query parameters nonce";
    const dataToSign = nonce;
    const signature = toB64Url(
      Buffer.from(await signArweaveData(wallet, dataToSign))
    );
    const { n: publicKey } = wallet;

    const isVerified = await verifyArweaveSignature({
      publicKey,
      signature,
      nonce,
    });

    expect(isVerified).to.be.true;
  });

  it("should pass for a valid signature with query parameters", async () => {
    const nonce =
      "should pass for a valid signature with query parameters nonce";
    const query: ParsedUrlQuery = {
      husky: "sings",
      shepherd: ["good", "boy"],
      corgi: "wow",
    };
    const postBodyData = JSON.stringify(query);
    const { n: publicKey } = wallet;

    const signature = toB64Url(
      Buffer.from(await signArweaveData(wallet, postBodyData + nonce))
    );

    const isVerified = await verifyArweaveSignature({
      publicKey,
      signature,
      postBodyData,
      nonce,
    });

    expect(isVerified).to.be.true;
  });

  it("should fail for an invalid signature", async () => {
    const nonce = "should fail for an invalid signature nonce";
    const invalidSignature = "invalid_signature";
    const { n: publicKey } = wallet;

    const isVerified = await verifyArweaveSignature({
      publicKey,
      signature: invalidSignature,
      nonce,
    });

    expect(isVerified).to.be.false;
  });
});

describe("verifyEthereumSignature", () => {
  it("should pass for a valid signature", async () => {
    const nonce =
      "should pass for a valid signature without query parameters nonce";

    const signature = await signEthereumData(testEthereumWallet, nonce);
    const publicKey = testEthereumWallet.publicKey;

    const isVerified = verifyEthereumSignature(publicKey, signature, nonce);

    expect(isVerified).to.be.true;
  });

  it("should fail for an invalid signature", async () => {
    const nonce = "should fail for an invalid signature nonce";
    const invalidSignature = "invalid_signature";
    const publicKey = testEthereumWallet.publicKey;

    const isVerified = verifyEthereumSignature(
      publicKey,
      invalidSignature,
      nonce
    );

    expect(isVerified).to.be.false;
  });
});

describe("verifySolanaSignature", () => {
  it("should pass for a valid signature", async () => {
    const nonce = "should pass for a valid signature nonce";

    const keypair = Keypair.fromSecretKey(Uint8Array.from(testSolanaWallet));
    const signature = await signSolanaData(keypair, nonce);
    const publicKey = keypair.publicKey.toBase58();

    const isVerified = await verifySolanaSignature(publicKey, signature, nonce);

    expect(isVerified).to.be.true;
  });

  it("should fail for an invalid signature", async () => {
    const nonce = "should fail for an invalid signature nonce";
    const invalidSignature = toB64Url(
      Buffer.from(new Uint8Array([1, 2, 3, 4, 5]))
    );
    const publicKey = Keypair.fromSecretKey(
      Uint8Array.from(testSolanaWallet)
    ).publicKey.toBase58();

    const isVerified = await verifySolanaSignature(
      publicKey,
      invalidSignature,
      nonce
    );

    expect(isVerified).to.be.false;
  });
});

describe("verifySigAndGetNativeAddress", () => {
  const nonce =
    "should return the correct addresses for valid signatures based on request data and nonce";

  const postBodyData = {
    tx_id: stubTxId1,
    destination_address: stubArweaveUserAddress,
  };
  const dataToSign = JSON.stringify(postBodyData) + nonce;
  it("should return the correct Arweave address for a valid Arweave signature", async () => {
    const arweaveSignature = toB64Url(
      Buffer.from(await signArweaveData(testArweaveWallet, dataToSign))
    );
    const arweavePublicKey = testArweaveWallet.n;

    const arweaveAddress = await verifySigAndGetNativeAddress({
      publicKey: arweavePublicKey,
      signature: arweaveSignature,
      postBodyData: JSON.stringify(postBodyData),
      nonce,
      signatureType: SignatureConfig.ARWEAVE,
    });

    expect(arweaveAddress).to.equal(
      "-kYy3_LcYeKhtqNNXDN6xTQ7hW8S5EV0jgq_6j8a830"
    );
  });

  it("should return the correct Ethereum address for a valid Ethereum signature", async () => {
    const ethereumSignature = await signEthereumData(
      testEthereumWallet,
      dataToSign
    );
    const ethereumPublicKey = testEthereumWallet.publicKey;

    const ethereumAddress = await verifySigAndGetNativeAddress({
      publicKey: ethereumPublicKey,
      signature: ethereumSignature,
      postBodyData: JSON.stringify(postBodyData),
      nonce,
      signatureType: SignatureConfig.ETHEREUM,
    });

    expect(ethereumAddress).to.equal(
      "0x1dB1187aDfa0E1d2f671eD64EBF86c295695FEe9"
    );
  });

  it("should return the correct Solana address for a valid Solana signature", async () => {
    const solanaKeypair = Keypair.fromSecretKey(
      Uint8Array.from(testSolanaWallet)
    );
    const solanaPublicKey = solanaKeypair.publicKey.toBase58();
    const solanaSignature = await signSolanaData(solanaKeypair, dataToSign);
    const solanaAddress = await verifySigAndGetNativeAddress({
      publicKey: solanaPublicKey,
      signature: solanaSignature,
      postBodyData: JSON.stringify(postBodyData),
      nonce,
      signatureType: SignatureConfig.SOLANA,
    });

    expect(solanaAddress).to.equal(
      "BTV1zY7njS5an91v9nphCK48d2vnMuecEgHLYiP25ycj"
    );
  });

  it("should return false for an invalid signature", async () => {
    const invalidSignature = "invalid_signature";
    const arweavePublicKey = testArweaveWallet.n;

    const address = await verifySigAndGetNativeAddress({
      publicKey: arweavePublicKey,
      signature: invalidSignature,
      postBodyData: JSON.stringify(postBodyData),
      nonce,
      signatureType: SignatureConfig.ARWEAVE,
    });

    expect(address).to.be.false;
  });
});
