import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const API_URL = process.env.QCURRENCY_API_URL ?? "http://127.0.0.1:8765";
const REPETITIONS = Number(process.env.BESU_REPETITIONS ?? 50);
const WARMUPS = Number(process.env.BESU_WARMUPS ?? 5);
const TOKEN_SIZE = 2048;
const TOKEN_VALUE = 100_000n;
const RECIPIENT_COUNTS = [2, 3, 5, 7] as const;
const SEED = 4_355_592;
const GAS_LIMITS = {
  deployment: 8_000_000n,
  grantRole: 200_000n,
  onboardRecipients: 2_000_000n,
  depositReserve: 200_000n,
  createPreparingToken: 1_000_000n,
  activateToken: 200_000n,
  redeemWithCertificate: 500_000n,
};

if (!Number.isInteger(REPETITIONS) || REPETITIONS < 1) {
  throw new Error("BESU_REPETITIONS must be a positive integer");
}
if (!Number.isInteger(WARMUPS) || WARMUPS < 0) {
  throw new Error("BESU_WARMUPS must be a nonnegative integer");
}

const runtimeConfiguration = JSON.parse(
  fs.readFileSync(path.resolve("..", "besu", "runtime", "experiment-config.json"), "utf8"),
);
const { ethers } = await hre.network.create();

async function getLatestCommittedBlock() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const blockNumber = await ethers.provider.getBlockNumber();
    const block = await ethers.provider.getBlock(blockNumber);
    if (block) return block;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Besu did not return the latest committed block within 10 seconds");
}

const signers = await ethers.getSigners();
const [admin, issuer, qps, holder] = signers;
const recipients = signers.slice(4, 11);
const adminWithNonce = new ethersLibrary.NonceManager(admin);
const issuerWithNonce = new ethersLibrary.NonceManager(issuer);
const qpsWithNonce = new ethersLibrary.NonceManager(qps);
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

async function post(route: string, body: object) {
  const started = performance.now();
  const response = await fetch(`${API_URL}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${route} failed: ${response.status} ${await response.text()}`);
  }
  return { data: await response.json(), elapsedMs: performance.now() - started };
}

async function confirmed(operation: () => Promise<any>) {
  const started = performance.now();
  const transaction = await operation();
  const submitted = performance.now();
  const receipt = await transaction.wait();
  const completed = performance.now();
  if (!receipt || receipt.status !== 1) {
    throw new Error("Besu transaction did not complete successfully");
  }
  return {
    hash: receipt.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    submissionMs: submitted - started,
    confirmationMs: completed - submitted,
    totalMs: completed - started,
  };
}

function quantile(values: number[], probability: number) {
  const ordered = [...values].sort((left, right) => left - right);
  const position = (ordered.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return ordered[lower];
  return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower);
}

function describe(values: number[]) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.length > 1
      ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1)
      : 0;
  const standardDeviation = Math.sqrt(variance);
  return {
    count: values.length,
    mean,
    standardDeviation,
    median: quantile(values, 0.5),
    p25: quantile(values, 0.25),
    p75: quantile(values, 0.75),
    p95: quantile(values, 0.95),
    minimum: Math.min(...values),
    maximum: Math.max(...values),
  };
}

const clientVersion = await ethers.provider.send("web3_clientVersion", []);
const validatorAddresses = await ethers.provider.send("qbft_getValidatorsByBlockNumber", [
  "latest",
]);
const peerCount = Number.parseInt(await ethers.provider.send("net_peerCount", []), 16);
if (validatorAddresses.length !== runtimeConfiguration.validatorCount) {
  throw new Error("Live validator count does not match the generated experiment configuration");
}

const deploymentStarted = performance.now();
const settlementFactory = await ethers.getContractFactory(
  "QCurrencySettlement",
  adminWithNonce,
);
const settlement = await settlementFactory.deploy({ gasLimit: GAS_LIMITS.deployment });
await settlement.waitForDeployment();
const deploymentMs = performance.now() - deploymentStarted;
await (
  await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address, {
    gasLimit: GAS_LIMITS.grantRole,
  })
).wait();
await (
  await settlement.grantRole(await settlement.QPS_ROLE(), qps.address, {
    gasLimit: GAS_LIMITS.grantRole,
  })
).wait();
await (
  await settlement.onboardRecipients(
    recipients.map((recipient) => recipient.address),
    { gasLimit: GAS_LIMITS.onboardRecipients },
  )
).wait();
const requiredReserve =
  TOKEN_VALUE * BigInt(RECIPIENT_COUNTS.length * (REPETITIONS + WARMUPS));
await (
  await settlement.connect(issuerWithNonce).depositReserve({
    value: requiredReserve,
    gasLimit: GAS_LIMITS.depositReserve,
  })
).wait();

const rawRows: any[] = [];
let nonce = 1n;

for (const recipientCount of RECIPIENT_COUNTS) {
  const routeWidth = Math.ceil(Math.log2(recipientCount));
  const totalRuns = REPETITIONS + WARMUPS;
  for (let run = 0; run < totalRuns; run += 1) {
    const selectedLabel = run % recipientCount;
    const measured = run >= WARMUPS;
    const prepared = await post("/prepare", {
      token_size: TOKEN_SIZE,
      detection_probability: 0.9,
      gamma_detection: 0.75,
      gamma_error: 0.08,
      minimum_check_count: 707,
      eligible_recipients: Array.from({ length: recipientCount }, (_, label) => label),
      profile: "moderate",
      mode: "honest",
      seed: SEED + recipientCount * 10_000 + run,
    });

    const qid = prepared.data.token_id;
    const policyHash = ethersLibrary.id(`qt1-besu-j${recipientCount}`);
    const latestBlock = await getLatestCommittedBlock();
    const create = await confirmed(() =>
      settlement.connect(issuerWithNonce).createPreparingToken(
        qid,
        holder.address,
        TOKEN_VALUE,
        Number(latestBlock.timestamp) + 3_600,
        3_600,
        30,
        TOKEN_SIZE,
        750_000,
        707,
        80_000,
        policyHash,
        prepared.data.preparation_commitment,
        recipients.slice(0, recipientCount).map((recipient) => recipient.address),
        { gasLimit: GAS_LIMITS.createPreparingToken },
      ),
    );
    const activate = await confirmed(() =>
      settlement.connect(qpsWithNonce).activateToken(qid, prepared.data.preparation_commitment, {
        gasLimit: GAS_LIMITS.activateToken,
      }),
    );

    const stageTwoStarted = performance.now();
    const presented = await post("/present", {
      token_id: qid,
      intended_recipient: selectedLabel,
    });
    const routed = await post("/route", {
      token_id: qid,
      routing_vector: presented.data.routing_vector,
    });
    const verified = await post("/verify/local", {
      presentation_id: presented.data.presentation_id,
      recipient: selectedLabel,
    });
    if (!verified.data.accepted) {
      throw new Error(`Honest presentation rejected for J=${recipientCount}, run=${run}`);
    }

    const token = await settlement.tokens(qid);
    const certificateBlock = await getLatestCommittedBlock();
    const certificate = {
      qid,
      holder: holder.address,
      recipientLabel: selectedLabel,
      recipient: recipients[selectedLabel].address,
      nonce,
      policyHash,
      evidenceHash: verified.data.evidence_hash,
      detectedCount: verified.data.detected_count,
      errorCount: verified.data.error_count,
      checkCount: verified.data.check_count,
      minimumBlockDetectedCount: verified.data.minimum_block_detected_count,
      minimumBlockCheckCount: verified.data.minimum_block_check_count,
      maximumBlockErrorPpm: verified.data.maximum_block_error_ppm,
      accepted: true,
      presentedAt: Number(certificateBlock.timestamp),
      validUntil: Number(token.submissionCutoff),
    };
    nonce += 1n;
    const signingStarted = performance.now();
    const signature = await recipients[selectedLabel].signTypedData(
      {
        name: "QCurrencySettlement",
        version: "3",
        chainId: network.chainId,
        verifyingContract: await settlement.getAddress(),
      },
      certificateTypes,
      certificate,
    );
    const signingMs = performance.now() - signingStarted;
    const operationalAssuranceMs = performance.now() - stageTwoStarted;
    const redeem = await confirmed(() =>
      settlement.redeemWithCertificate(certificate, signature, {
        gasLimit: GAS_LIMITS.redeemWithCertificate,
      }),
    );
    const stageTwoTotalMs = performance.now() - stageTwoStarted;

    const finalToken = await settlement.tokens(qid);
    if (Number(finalToken.state) !== 4) {
      throw new Error(`Token ${qid} did not reach REDEEMED`);
    }

    if (measured) {
      rawRows.push({
        validatorCount: runtimeConfiguration.validatorCount,
        blockPeriodSeconds: runtimeConfiguration.blockPeriodSeconds,
        requestTimeoutSeconds: runtimeConfiguration.requestTimeoutSeconds,
        recipientCount,
        routeWidth,
        run: run - WARMUPS,
        selectedLabel,
        prepareMs: prepared.elapsedMs,
        presentMs: presented.elapsedMs,
        routeMs: routed.elapsedMs,
        localVerificationMs: verified.elapsedMs,
        signingMs,
        operationalAssuranceMs,
        settlementSubmissionMs: redeem.submissionMs,
        settlementConfirmationMs: redeem.confirmationMs,
        settlementTotalMs: redeem.totalMs,
        stageTwoTotalMs,
        assuranceLeadMs: stageTwoTotalMs - operationalAssuranceMs,
        createConfirmationMs: create.confirmationMs,
        activateConfirmationMs: activate.confirmationMs,
        createGas: create.gasUsed,
        activateGas: activate.gasUsed,
        redeemGas: redeem.gasUsed,
        settlementBlock: redeem.blockNumber,
        transactionHash: redeem.hash,
      });
    }
  }
}

const reserveHolds =
  (await settlement.accountedReserve()) === (await settlement.totalReserve());
if (!reserveHolds) throw new Error("Reserve invariant failed after Besu benchmark");

const summary = Object.fromEntries(
  RECIPIENT_COUNTS.map((recipientCount) => {
    const rows = rawRows.filter((row) => row.recipientCount === recipientCount);
    return [
      String(recipientCount),
      {
        recipientCount,
        routeWidth: Math.ceil(Math.log2(recipientCount)),
        operationalAssuranceMs: describe(rows.map((row) => row.operationalAssuranceMs)),
        localVerificationMs: describe(rows.map((row) => row.localVerificationMs)),
        settlementConfirmationMs: describe(rows.map((row) => row.settlementConfirmationMs)),
        settlementTotalMs: describe(rows.map((row) => row.settlementTotalMs)),
        stageTwoTotalMs: describe(rows.map((row) => row.stageTwoTotalMs)),
        assuranceLeadMs: describe(rows.map((row) => row.assuranceLeadMs)),
      },
    ];
  }),
);

const outputDirectory = path.resolve("..", "outputs", "processed");
fs.mkdirSync(outputDirectory, { recursive: true });
const topologyName = `validators${runtimeConfiguration.validatorCount}`;
const fieldNames = Object.keys(rawRows[0]);
const csv = [
  fieldNames.join(","),
  ...rawRows.map((row) => fieldNames.map((field) => row[field]).join(",")),
].join("\n");
fs.writeFileSync(path.join(outputDirectory, `besu_latency_raw_${topologyName}.csv`), csv);
fs.writeFileSync(
  path.join(outputDirectory, `besu_latency_summary_${topologyName}.json`),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      clientVersion,
      chainId: network.chainId.toString(),
      validatorCount: validatorAddresses.length,
      peerCount,
      blockPeriodSeconds: runtimeConfiguration.blockPeriodSeconds,
      requestTimeoutSeconds: runtimeConfiguration.requestTimeoutSeconds,
      nonceManagement: "ethers NonceManager per submitting signer",
      explicitGasLimits: Object.fromEntries(
        Object.entries(GAS_LIMITS).map(([name, value]) => [name, value.toString()]),
      ),
      hostEnvironment: {
        platform: os.platform(),
        release: os.release(),
        architecture: os.arch(),
        processor: os.cpus()[0]?.model ?? "unknown",
        logicalProcessors: os.cpus().length,
        totalMemoryBytes: os.totalmem(),
        nodeVersion: process.version,
      },
      contractAddress: await settlement.getAddress(),
      contractDeploymentMs: deploymentMs,
      tokenSizePerBlock: TOKEN_SIZE,
      repetitions: REPETITIONS,
      warmups: WARMUPS,
      recipientCounts: RECIPIENT_COUNTS,
      reserveInvariantHolds: reserveHolds,
      summary,
    },
    null,
    2,
  ),
);

console.log(
  JSON.stringify(
    {
      validatorCount: validatorAddresses.length,
      peerCount,
      repetitions: REPETITIONS,
      warmups: WARMUPS,
      rows: rawRows.length,
      reserveInvariantHolds: reserveHolds,
      summary,
    },
    null,
    2,
  ),
);
