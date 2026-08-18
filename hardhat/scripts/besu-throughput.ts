import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const TOKEN_VALUE = 100_000n;
const TOKEN_SIZE = 2_048;
const BATCH_SIZES = (process.env.BESU_BATCH_SIZES ?? "1,10,25,50,100")
  .split(",")
  .map(Number);
const REPETITIONS = Number(process.env.BESU_THROUGHPUT_REPETITIONS ?? 10);
const WARMUPS = Number(process.env.BESU_THROUGHPUT_WARMUPS ?? 2);
const GAS_LIMITS = {
  deployment: 8_000_000n,
  grantRole: 200_000n,
  onboardRecipients: 2_000_000n,
  depositReserve: 200_000n,
  createPreparingToken: 1_000_000n,
  activateToken: 200_000n,
  redeemWithCertificate: 500_000n,
};

if (
  BATCH_SIZES.some((value) => !Number.isInteger(value) || value < 1) ||
  !Number.isInteger(REPETITIONS) ||
  REPETITIONS < 1 ||
  !Number.isInteger(WARMUPS) ||
  WARMUPS < 0
) {
  throw new Error("Invalid Besu throughput experiment configuration");
}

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
  return {
    count: values.length,
    mean,
    standardDeviation: Math.sqrt(variance),
    median: quantile(values, 0.5),
    p25: quantile(values, 0.25),
    p75: quantile(values, 0.75),
    p95: quantile(values, 0.95),
    minimum: Math.min(...values),
    maximum: Math.max(...values),
  };
}

const configuration = JSON.parse(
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

const [admin, issuer, qps, holder, recipient, alternativeRecipient] =
  await ethers.getSigners();
const adminWithNonce = new ethersLibrary.NonceManager(admin);
const issuerWithNonce = new ethersLibrary.NonceManager(issuer);
const qpsWithNonce = new ethersLibrary.NonceManager(qps);
const network = await ethers.provider.getNetwork();
const validators = await ethers.provider.send("qbft_getValidatorsByBlockNumber", ["latest"]);
if (validators.length !== configuration.validatorCount) {
  throw new Error("Live validator count does not match the experiment configuration");
}

const settlementFactory = await ethers.getContractFactory(
  "QCurrencySettlement",
  adminWithNonce,
);
const settlement = await settlementFactory.deploy({ gasLimit: GAS_LIMITS.deployment });
await settlement.waitForDeployment();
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
  await settlement.onboardRecipients([recipient.address, alternativeRecipient.address], {
    gasLimit: GAS_LIMITS.onboardRecipients,
  })
).wait();

const totalTokens =
  BATCH_SIZES.reduce((sum, value) => sum + value, 0) * (REPETITIONS + WARMUPS);
await (
  await settlement
    .connect(issuerWithNonce)
    .depositReserve({
      value: TOKEN_VALUE * BigInt(totalTokens),
      gasLimit: GAS_LIMITS.depositReserve,
    })
).wait();

const submitterWithNonce = adminWithNonce;
const policyHash = ethersLibrary.id("qt1-besu-throughput-policy");
const domain = {
  name: "QCurrencySettlement",
  version: "3",
  chainId: network.chainId,
  verifyingContract: await settlement.getAddress(),
};

const batchRows: any[] = [];
const transactionRows: any[] = [];
let tokenIndex = 0;
let certificateNonce = 1n;

for (const batchSize of BATCH_SIZES) {
  for (let repetition = 0; repetition < REPETITIONS + WARMUPS; repetition += 1) {
    const measured = repetition >= WARMUPS;
    const preparationBlock = await getLatestCommittedBlock();
    const expiresAt = Number(preparationBlock.timestamp) + 7_200;
    const entries = Array.from({ length: batchSize }, () => {
      const index = tokenIndex;
      tokenIndex += 1;
      return {
        index,
        qid: ethersLibrary.id(`besu-throughput-token-${index}`),
        commitment: ethersLibrary.id(`besu-throughput-commitment-${index}`),
      };
    });

    const createTransactions = await Promise.all(
      entries.map((entry) =>
        settlement.connect(issuerWithNonce).createPreparingToken(
          entry.qid,
          holder.address,
          TOKEN_VALUE,
          expiresAt,
          3_600,
          30,
          TOKEN_SIZE,
          750_000,
          707,
          80_000,
          policyHash,
           entry.commitment,
           [recipient.address, alternativeRecipient.address],
           { gasLimit: GAS_LIMITS.createPreparingToken },
         ),
      ),
    );
    await Promise.all(createTransactions.map((transaction) => transaction.wait()));

    const activationTransactions = await Promise.all(
      entries.map((entry) =>
        settlement.connect(qpsWithNonce).activateToken(entry.qid, entry.commitment, {
          gasLimit: GAS_LIMITS.activateToken,
        }),
      ),
    );
    await Promise.all(activationTransactions.map((transaction) => transaction.wait()));

    const certificateBlock = await getLatestCommittedBlock();
    const certificates = await Promise.all(
      entries.map(async (entry) => {
        const certificate = {
          qid: entry.qid,
          holder: holder.address,
          recipientLabel: 0,
          recipient: recipient.address,
          nonce: certificateNonce++,
          policyHash,
          evidenceHash: ethersLibrary.id(`besu-throughput-evidence-${entry.index}`),
          detectedCount: 1_800,
          errorCount: 10,
          checkCount: 900,
          minimumBlockDetectedCount: 1_800,
          minimumBlockCheckCount: 900,
          maximumBlockErrorPpm: 20_000,
          accepted: true,
          presentedAt: Number(certificateBlock.timestamp),
          validUntil: expiresAt + 3_600,
        };
        return {
          ...entry,
          certificate,
          signature: await recipient.signTypedData(domain, certificateTypes, certificate),
        };
      }),
    );

    const batchStarted = performance.now();
    const outcomes = await Promise.all(
      certificates.map(async (entry) => {
        const started = performance.now();
        const transaction = await settlement
          .connect(submitterWithNonce)
          .redeemWithCertificate(entry.certificate, entry.signature, {
            gasLimit: GAS_LIMITS.redeemWithCertificate,
          });
        const submitted = performance.now();
        const receipt = await transaction.wait();
        const completed = performance.now();
        if (!receipt || receipt.status !== 1) {
          throw new Error(`Redemption failed for ${entry.qid}`);
        }
        return {
          qid: entry.qid,
          transactionHash: receipt.hash,
          blockNumber: receipt.blockNumber,
          gasUsed: Number(receipt.gasUsed),
          submissionMs: submitted - started,
          confirmationMs: completed - submitted,
          totalMs: completed - started,
        };
      }),
    );
    const batchCompleted = performance.now();

    const states = await Promise.all(entries.map((entry) => settlement.tokens(entry.qid)));
    if (states.some((token) => Number(token.state) !== 4)) {
      throw new Error(`A token in batch ${batchSize}/${repetition} did not reach REDEEMED`);
    }

    if (measured) {
      const wallTimeMs = batchCompleted - batchStarted;
      const uniqueBlocks = new Set(outcomes.map((outcome) => outcome.blockNumber)).size;
      batchRows.push({
        validatorCount: configuration.validatorCount,
        batchSize,
        repetition: repetition - WARMUPS,
        wallTimeMs,
        completedTransactions: outcomes.length,
        throughputTransactionsPerSecond: outcomes.length / (wallTimeMs / 1_000),
        uniqueSettlementBlocks: uniqueBlocks,
        transactionsPerSettlementBlock: outcomes.length / uniqueBlocks,
        firstSettlementBlock: Math.min(...outcomes.map((outcome) => outcome.blockNumber)),
        lastSettlementBlock: Math.max(...outcomes.map((outcome) => outcome.blockNumber)),
      });
      transactionRows.push(
        ...outcomes.map((outcome) => ({
          validatorCount: configuration.validatorCount,
          batchSize,
          repetition: repetition - WARMUPS,
          ...outcome,
        })),
      );
    }
  }
}

const reserveInvariantHolds =
  (await settlement.accountedReserve()) === (await settlement.totalReserve());
if (!reserveInvariantHolds) throw new Error("Reserve invariant failed after throughput test");

const summary = Object.fromEntries(
  BATCH_SIZES.map((batchSize) => {
    const rows = batchRows.filter((row) => row.batchSize === batchSize);
    const transactions = transactionRows.filter((row) => row.batchSize === batchSize);
    return [
      String(batchSize),
      {
        batchSize,
        throughputTransactionsPerSecond: describe(
          rows.map((row) => row.throughputTransactionsPerSecond),
        ),
        batchWallTimeMs: describe(rows.map((row) => row.wallTimeMs)),
        transactionsPerSettlementBlock: describe(
          rows.map((row) => row.transactionsPerSettlementBlock),
        ),
        transactionConfirmationMs: describe(
          transactions.map((row) => row.confirmationMs),
        ),
        transactionGasUsed: describe(transactions.map((row) => row.gasUsed)),
      },
    ];
  }),
);

const outputDirectory = path.resolve("..", "outputs", "processed");
fs.mkdirSync(outputDirectory, { recursive: true });
const topologyName = `validators${configuration.validatorCount}`;

function writeCsv(fileName: string, rows: any[]) {
  const fields = Object.keys(rows[0]);
  fs.writeFileSync(
    path.join(outputDirectory, fileName),
    [
      fields.join(","),
      ...rows.map((row) => fields.map((field) => row[field]).join(",")),
    ].join("\n"),
  );
}

writeCsv(`besu_throughput_batches_${topologyName}.csv`, batchRows);
writeCsv(`besu_throughput_transactions_${topologyName}.csv`, transactionRows);
fs.writeFileSync(
  path.join(outputDirectory, `besu_throughput_summary_${topologyName}.json`),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      besuVersion: await ethers.provider.send("web3_clientVersion", []),
      chainId: network.chainId.toString(),
      validatorCount: validators.length,
      blockPeriodSeconds: configuration.blockPeriodSeconds,
      requestTimeoutSeconds: configuration.requestTimeoutSeconds,
      nonceManagement: "ethers NonceManager per submitting signer",
      hostEnvironment: {
        platform: os.platform(),
        release: os.release(),
        architecture: os.arch(),
        processor: os.cpus()[0]?.model ?? "unknown",
        logicalProcessors: os.cpus().length,
        totalMemoryBytes: os.totalmem(),
        nodeVersion: process.version,
      },
      batchSizes: BATCH_SIZES,
      repetitions: REPETITIONS,
      warmups: WARMUPS,
      explicitGasLimits: Object.fromEntries(
        Object.entries(GAS_LIMITS).map(([name, value]) => [name, value.toString()]),
      ),
      totalMeasuredTransactions: transactionRows.length,
      reserveInvariantHolds,
      summary,
    },
    null,
    2,
  ),
);

console.log(
  JSON.stringify(
    {
      validatorCount: validators.length,
      totalMeasuredTransactions: transactionRows.length,
      reserveInvariantHolds,
      summary,
    },
    null,
    2,
  ),
);
