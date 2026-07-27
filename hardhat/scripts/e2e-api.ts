import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const api = process.env.QCURRENCY_API_URL ?? "http://127.0.0.1:8765";
const RECIPIENT_COUNT = 5;
const SELECTED_LABEL = 3;
const TOKEN_SIZE = 2048;

const { ethers } = await hre.network.create();
const signers = await ethers.getSigners();
const [admin, issuer, qps, holder] = signers;
const recipients = signers.slice(4, 4 + RECIPIENT_COUNT);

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
  token_size: TOKEN_SIZE,
  detection_probability: 0.9,
  gamma_detection: 0.75,
  gamma_error: 0.08,
  minimum_check_count: 707,
  eligible_recipients: Array.from({ length: RECIPIENT_COUNT }, (_, label) => label),
  profile: "moderate",
  mode: "honest",
  seed: 4355592,
});
const presented = await post("/present", {
  token_id: prepared.data.token_id,
  intended_recipient: SELECTED_LABEL,
});
const routed = await post("/route", {
  token_id: prepared.data.token_id,
  routing_vector: presented.data.routing_vector,
});
const verified = await post("/verify/local", {
  presentation_id: presented.data.presentation_id,
  recipient: SELECTED_LABEL,
});
if (!verified.data.accepted) {
  throw new Error("honest multi-recipient QT1 presentation was not accepted");
}

const settlement = await ethers.deployContract("QCurrencySettlement");
await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address);
await settlement.grantRole(await settlement.QPS_ROLE(), qps.address);
await settlement.onboardRecipients(recipients.map((recipient) => recipient.address));
await settlement.connect(issuer).depositReserve({ value: 1_000_000n });

const block = await ethers.provider.getBlock("latest");
const now = Number(block!.timestamp);
const policyHash = ethersLibrary.id("qt1-multi-recipient-policy-v3");
const qid = prepared.data.token_id;
const createTransaction = await settlement.connect(issuer).createPreparingToken(
  qid,
  holder.address,
  100_000n,
  now + 100,
  100,
  30,
  TOKEN_SIZE,
  750_000,
  707,
  80_000,
  policyHash,
  prepared.data.preparation_commitment,
  recipients.map((recipient) => recipient.address),
);
const createReceipt = await createTransaction.wait();
const activateTransaction = await settlement
  .connect(qps)
  .activateToken(qid, prepared.data.preparation_commitment);
const activateReceipt = await activateTransaction.wait();
const token = await settlement.tokens(qid);
const network = await ethers.provider.getNetwork();

const certificateTypes = {
  Certificate: [
    { name: "qid", type: "bytes32" },
    { name: "holder", type: "address" },
    { name: "recipientLabel", type: "uint8" },
    { name: "recipient", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "policyHash", type: "bytes32" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "detectedCount", type: "uint32" },
    { name: "errorCount", type: "uint32" },
    { name: "checkCount", type: "uint32" },
    { name: "minimumBlockDetectedCount", type: "uint32" },
    { name: "minimumBlockCheckCount", type: "uint32" },
    { name: "maximumBlockErrorPpm", type: "uint32" },
    { name: "accepted", type: "bool" },
    { name: "presentedAt", type: "uint64" },
    { name: "validUntil", type: "uint64" },
  ],
};

function certificateFor(label: number) {
  return {
    qid,
    holder: holder.address,
    recipientLabel: label,
    recipient: recipients[label].address,
    nonce: BigInt(label + 1),
    policyHash,
    evidenceHash:
      label === SELECTED_LABEL
        ? verified.data.evidence_hash
        : ethersLibrary.id(`nonselected-evidence-${label}`),
    detectedCount: verified.data.detected_count,
    errorCount: verified.data.error_count,
    checkCount: verified.data.check_count,
    minimumBlockDetectedCount: verified.data.minimum_block_detected_count,
    minimumBlockCheckCount: verified.data.minimum_block_check_count,
    maximumBlockErrorPpm: verified.data.maximum_block_error_ppm,
    accepted: true,
    presentedAt: Number(token.activatedAt),
    validUntil: Number(token.submissionCutoff),
  };
}

const selectedCertificate = certificateFor(SELECTED_LABEL);
const selectedSignature = await recipients[SELECTED_LABEL].signTypedData(
  {
    name: "QCurrencySettlement",
    version: "3",
    chainId: network.chainId,
    verifyingContract: await settlement.getAddress(),
  },
  certificateTypes,
  selectedCertificate,
);
const redeemTransaction = await settlement.redeemWithCertificate(
  selectedCertificate,
  selectedSignature,
);
const redeemReceipt = await redeemTransaction.wait();

const rejectedAlternativeLabels: number[] = [];
for (let label = 0; label < RECIPIENT_COUNT; label += 1) {
  if (label === SELECTED_LABEL) {
    continue;
  }
  const alternativeCertificate = certificateFor(label);
  const alternativeSignature = await recipients[label].signTypedData(
    {
      name: "QCurrencySettlement",
      version: "3",
      chainId: network.chainId,
      verifyingContract: await settlement.getAddress(),
    },
    certificateTypes,
    alternativeCertificate,
  );
  try {
    await settlement.redeemWithCertificate(alternativeCertificate, alternativeSignature);
  } catch {
    rejectedAlternativeLabels.push(label);
  }
}

const totalReserve = await settlement.totalReserve();
const accountedReserve = await settlement.accountedReserve();
const output = {
  pipeline: [
    "FastAPI prepares M independent QT1 blocks",
    "holder fixes one immutable Stage-I transcript",
    "holder selects one recipient after preparation",
    "QPS accepts one blind one-byte routing vector",
    "selected recipient performs local per-block verification",
    "selected recipient signs an EIP-712 certificate",
    "Hardhat records one canonical redemption",
    "all alternative recipient redemptions are rejected",
  ],
  multiRecipientPolicy: {
    recipientCount: RECIPIENT_COUNT,
    routeWidth: prepared.data.route_width,
    tokenSizePerBlock: TOKEN_SIZE,
    totalQuantumStates: prepared.data.total_quantum_states,
    selectedLabel: SELECTED_LABEL,
    rejectedAlternativeLabels,
    allAlternativesRejected: rejectedAlternativeLabels.length === RECIPIENT_COUNT - 1,
  },
  apiMs: {
    prepare: prepared.elapsedMs,
    present: presented.elapsedMs,
    route: routed.elapsedMs,
    verify: verified.elapsedMs,
  },
  binding: {
    preparationCommitment: prepared.data.preparation_commitment,
    routingVector: presented.data.routing_vector,
    routingCommitment: routed.data.routing_commitment,
    preparationMatches:
      prepared.data.preparation_commitment === presented.data.preparation_commitment,
    blindRouteMatches: routed.data.routing_vector === presented.data.routing_vector,
  },
  verification: {
    accepted: verified.data.accepted,
    detectedCount: verified.data.detected_count,
    checkCount: verified.data.check_count,
    errorCount: verified.data.error_count,
    minimumBlockDetectedCount: verified.data.minimum_block_detected_count,
    minimumBlockCheckCount: verified.data.minimum_block_check_count,
    maximumBlockErrorPpm: verified.data.maximum_block_error_ppm,
    blockErrorCounts: verified.data.block_error_counts,
    blockErrorRates: verified.data.block_error_rates,
  },
  gas: {
    createPreparingToken: createReceipt!.gasUsed.toString(),
    activateToken: activateReceipt!.gasUsed.toString(),
    redeemWithCertificate: redeemReceipt!.gasUsed.toString(),
  },
  finalState: Number((await settlement.tokens(qid)).state),
  reserveInvariant: {
    totalReserve: totalReserve.toString(),
    accountedReserve: accountedReserve.toString(),
    holds: totalReserve === accountedReserve,
  },
};

if (!output.multiRecipientPolicy.allAlternativesRejected || !output.reserveInvariant.holds) {
  throw new Error("end-to-end multi-recipient invariants failed");
}

const outputPath = path.resolve("..", "outputs", "processed", "e2e_api_hardhat.json");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2), "utf8");
console.log(JSON.stringify(output, null, 2));
