import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const api = process.env.QCURRENCY_API_URL ?? "http://127.0.0.1:8765";
const { ethers } = await hre.network.create();
const [admin, issuer, qps, holder, recipient] = await ethers.getSigners();

async function post(route: string, body: object) {
  const start = performance.now();
  const response = await fetch(`${api}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${route} failed: ${response.status} ${await response.text()}`);
  }
  return { data: await response.json(), elapsedMs: performance.now() - start };
}

const prepared = await post("/prepare", {
  token_size: 2048,
  detection_probability: 0.9,
  gamma_detection: 0.75,
  gamma_error: 0.08,
  minimum_check_count: 707,
  eligible_recipients: [0],
  profile: "moderate",
  mode: "honest",
  seed: 4355592,
});
const presented = await post("/present", {
  token_id: prepared.data.token_id,
  intended_recipient: 0,
});
const routed = await post("/route", {
  token_id: prepared.data.token_id,
  routing_bit: presented.data.routing_bit,
});
const verified = await post("/verify/local", {
  presentation_id: presented.data.presentation_id,
  recipient: 0,
});
if (!verified.data.accepted) {
  throw new Error("honest QT1 presentation was not accepted");
}

const settlement = await ethers.deployContract("QCurrencySettlement");
await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address);
await settlement.grantRole(await settlement.QPS_ROLE(), qps.address);
await settlement.grantRole(await settlement.VERIFIER_ROLE(), recipient.address);
await settlement.setRecipientEligibility(recipient.address, true);
await settlement.connect(issuer).depositReserve({ value: 1_000_000n });

const block = await ethers.provider.getBlock("latest");
const now = Number(block!.timestamp);
const policyHash = ethersLibrary.id("qt1-policy-v2");
const qid = prepared.data.token_id;
const createTransaction = await settlement.connect(issuer).createPreparingToken(
  qid,
  holder.address,
  100_000n,
  now + 100,
  100,
  30,
  2048,
  750_000,
  707,
  80_000,
  policyHash,
  prepared.data.preparation_commitment,
  [recipient.address],
);
const createReceipt = await createTransaction.wait();
const activateTransaction = await settlement
  .connect(qps)
  .activateToken(qid, prepared.data.preparation_commitment);
const activateReceipt = await activateTransaction.wait();
const token = await settlement.tokens(qid);

const network = await ethers.provider.getNetwork();
const certificate = {
  qid,
  holder: holder.address,
  recipient: recipient.address,
  nonce: 1n,
  policyHash,
  evidenceHash: verified.data.evidence_hash,
  detectedCount: verified.data.detected_count,
  errorCount: verified.data.error_count,
  checkCount: verified.data.check_count,
  accepted: verified.data.accepted,
  presentedAt: Number(token.activatedAt),
  validUntil: Number(token.submissionCutoff),
};
const types = {
  Certificate: [
    { name: "qid", type: "bytes32" },
    { name: "holder", type: "address" },
    { name: "recipient", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "policyHash", type: "bytes32" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "detectedCount", type: "uint32" },
    { name: "errorCount", type: "uint32" },
    { name: "checkCount", type: "uint32" },
    { name: "accepted", type: "bool" },
    { name: "presentedAt", type: "uint64" },
    { name: "validUntil", type: "uint64" },
  ],
};
const signature = await recipient.signTypedData(
  {
    name: "QCurrencySettlement",
    version: "2",
    chainId: network.chainId,
    verifyingContract: await settlement.getAddress(),
  },
  types,
  certificate,
);
const redeemTransaction = await settlement.redeemWithCertificate(certificate, signature);
const redeemReceipt = await redeemTransaction.wait();

const output = {
  pipeline: [
    "FastAPI prepare",
    "holder wallet fixes one QT1 presentation candidate",
    "QPS accepts one blind QT1 route",
    "recipient-local verification",
    "EIP-712 recipient certificate",
    "Hardhat canonical redemption",
  ],
  apiMs: {
    prepare: prepared.elapsedMs,
    present: presented.elapsedMs,
    route: routed.elapsedMs,
    verify: verified.elapsedMs,
  },
  binding: {
    preparationCommitment: prepared.data.preparation_commitment,
    routingBit: presented.data.routing_bit,
    routingCommitment: routed.data.routing_commitment,
    preparationMatches:
      prepared.data.preparation_commitment === presented.data.preparation_commitment,
    blindRouteMatches: routed.data.routing_bit === presented.data.routing_bit,
  },
  verification: {
    accepted: verified.data.accepted,
    detectedCount: verified.data.detected_count,
    checkCount: verified.data.check_count,
    minimumCheckCount: verified.data.minimum_check_count,
    errorCount: verified.data.error_count,
    errorRate: verified.data.error_rate,
  },
  gas: {
    createPreparingToken: createReceipt!.gasUsed.toString(),
    activateToken: activateReceipt!.gasUsed.toString(),
    redeemWithCertificate: redeemReceipt!.gasUsed.toString(),
  },
  finalState: Number((await settlement.tokens(qid)).state),
  reserveInvariant: {
    totalReserve: (await settlement.totalReserve()).toString(),
    accountedReserve: (await settlement.accountedReserve()).toString(),
    holds: (await settlement.totalReserve()) === (await settlement.accountedReserve()),
  },
};

const outputPath = path.resolve("..", "outputs", "processed", "e2e_api_hardhat.json");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2), "utf8");
console.log(JSON.stringify(output, null, 2));
