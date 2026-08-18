import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const COMPOSE_FILE = path.resolve("..", "besu", "docker-compose.yml");
const TOKEN_VALUE = 100_000n;
const WITHIN_THRESHOLD_COMMIT_TIMEOUT_MS = 180_000;
const GAS_LIMITS = {
  deployment: 8_000_000n,
  grantRole: 200_000n,
  onboardRecipients: 2_000_000n,
  depositReserve: 200_000n,
  createPreparingToken: 1_000_000n,
  activateToken: 200_000n,
  redeemWithCertificate: 500_000n,
};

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

function compose(...arguments_: string[]) {
  execFileSync("docker", ["compose", "-f", COMPOSE_FILE, ...arguments_], {
    stdio: "inherit",
  });
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const configuration = JSON.parse(
  fs.readFileSync(path.resolve("..", "besu", "runtime", "experiment-config.json"), "utf8"),
);
if (![4, 7].includes(configuration.validatorCount)) {
  throw new Error("The fault experiment requires the four- or seven-validator topology");
}
const validatorCount = Number(configuration.validatorCount);
const toleratedFaultCount = Math.floor((validatorCount - 1) / 3);
const toleratedUnavailable = Array.from(
  { length: toleratedFaultCount },
  (_, index) => `validator${validatorCount - index}`,
);
const quorumBreakingValidator = `validator${validatorCount - toleratedFaultCount}`;
const outputFile = path.resolve(
  "..",
  "outputs",
  "processed",
  `besu_fault_validators${validatorCount}.json`,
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

async function waitForBlockProductionAfter(
  baselineBlockNumber: number,
  timeoutMilliseconds: number,
) {
  const started = performance.now();
  while (performance.now() - started < timeoutMilliseconds) {
    const blockNumber = await ethers.provider.getBlockNumber();
    if (blockNumber > baselineBlockNumber) {
      return {
        blockNumber,
        elapsedMs: performance.now() - started,
      };
    }
    await sleep(1_000);
  }
  return null;
}

function serializeTransactionResponse(transaction: any) {
  const transactionFields: Record<string, any> = {
    type: transaction.type,
    to: transaction.to,
    nonce: transaction.nonce,
    gasLimit: transaction.gasLimit,
    data: transaction.data,
    value: transaction.value,
    chainId: transaction.chainId,
    accessList: transaction.accessList,
    signature: transaction.signature,
  };
  if (transaction.type === 2 || transaction.maxFeePerGas !== null) {
    transactionFields.maxFeePerGas = transaction.maxFeePerGas;
    transactionFields.maxPriorityFeePerGas = transaction.maxPriorityFeePerGas;
  } else {
    transactionFields.gasPrice = transaction.gasPrice;
  }
  return ethersLibrary.Transaction.from(transactionFields).serialized;
}

const [admin, issuer, qps, holder, recipient, alternativeRecipient] =
  await ethers.getSigners();
const adminWithNonce = new ethersLibrary.NonceManager(admin);
const issuerWithNonce = new ethersLibrary.NonceManager(issuer);
const qpsWithNonce = new ethersLibrary.NonceManager(qps);
const network = await ethers.provider.getNetwork();
const validatorAddresses = await ethers.provider.send("qbft_getValidatorsByBlockNumber", [
  "latest",
]);
if (validatorAddresses.length !== validatorCount) {
  throw new Error("The connected Besu validator count differs from the experiment configuration");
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
await (
  await settlement.connect(issuerWithNonce).depositReserve({
    value: TOKEN_VALUE * 2n,
    gasLimit: GAS_LIMITS.depositReserve,
  })
).wait();

const policyHash = ethersLibrary.id("qt1-besu-fault-policy");
const tokens: Array<{ qid: string; certificate: any; signature: string }> = [];
for (let index = 0; index < 2; index += 1) {
  const qid = ethersLibrary.id(`besu-fault-token-${index}`);
  const commitment = ethersLibrary.id(`besu-fault-commitment-${index}`);
  const block = await getLatestCommittedBlock();
  await (
    await settlement.connect(issuerWithNonce).createPreparingToken(
      qid,
      holder.address,
      TOKEN_VALUE,
      Number(block.timestamp) + 3_600,
      3_600,
      30,
      2_048,
      750_000,
      707,
      80_000,
      policyHash,
      commitment,
      [recipient.address, alternativeRecipient.address],
      { gasLimit: GAS_LIMITS.createPreparingToken },
    )
  ).wait();
  await (
    await settlement.connect(qpsWithNonce).activateToken(qid, commitment, {
      gasLimit: GAS_LIMITS.activateToken,
    })
  ).wait();
  const token = await settlement.tokens(qid);
  const certificateBlock = await getLatestCommittedBlock();
  const certificate = {
    qid,
    holder: holder.address,
    recipientLabel: 0,
    recipient: recipient.address,
    nonce: BigInt(index + 1),
    policyHash,
    evidenceHash: ethersLibrary.id(`besu-fault-evidence-${index}`),
    detectedCount: 1_800,
    errorCount: 10,
    checkCount: 900,
    minimumBlockDetectedCount: 1_800,
    minimumBlockCheckCount: 900,
    maximumBlockErrorPpm: 20_000,
    accepted: true,
    presentedAt: Number(certificateBlock.timestamp),
    validUntil: Number(token.submissionCutoff),
  };
  const signature = await recipient.signTypedData(
    {
      name: "QCurrencySettlement",
      version: "3",
      chainId: network.chainId,
      verifyingContract: await settlement.getAddress(),
    },
    certificateTypes,
    certificate,
  );
  tokens.push({ qid, certificate, signature });
}

const stoppedServices = new Set<string>();
try {
  const baselineHeight = await ethers.provider.getBlockNumber();

  for (const service of toleratedUnavailable) {
    compose("stop", service);
    stoppedServices.add(service);
  }
  await sleep(3_000);
  const toleratedFaultsStarted = performance.now();
  const toleratedFaultsTransaction = await settlement.redeemWithCertificate(
    tokens[0].certificate,
    tokens[0].signature,
    { gasLimit: GAS_LIMITS.redeemWithCertificate },
  );
  const toleratedFaultsReceipt = await withTimeout(
    toleratedFaultsTransaction.wait(),
    WITHIN_THRESHOLD_COMMIT_TIMEOUT_MS,
  );
  const toleratedFaultsMs = performance.now() - toleratedFaultsStarted;
  if (!toleratedFaultsReceipt || toleratedFaultsReceipt.status !== 1) {
    throw new Error("Settlement did not commit within the configured QBFT fault threshold");
  }

  compose("stop", quorumBreakingValidator);
  stoppedServices.add(quorumBreakingValidator);
  await sleep(4_000);
  const pauseWindowStartBlock = await ethers.provider.getBlockNumber();
  await sleep(6_000);
  const pauseWindowEndBlock = await ethers.provider.getBlockNumber();

  const pausedTransaction = await settlement.redeemWithCertificate(
    tokens[1].certificate,
    tokens[1].signature,
    { gasLimit: GAS_LIMITS.redeemWithCertificate },
  );
  const pausedObservationStarted = performance.now();
  const receiptDuringPause = await withTimeout(pausedTransaction.wait(), 8_000);
  const pausedObservationMs = performance.now() - pausedObservationStarted;
  if (receiptDuringPause) {
    throw new Error("Settlement unexpectedly committed after validator availability fell below quorum");
  }

  const recoveryStarted = performance.now();
  compose("start", quorumBreakingValidator);
  stoppedServices.delete(quorumBreakingValidator);
  const resumedBlock = await waitForBlockProductionAfter(pauseWindowEndBlock, 600_000);
  if (!resumedBlock) {
    throw new Error("QBFT block production did not resume after quorum was restored");
  }

  let transactionRebroadcast = false;
  let recoveredReceipt = await withTimeout(pausedTransaction.wait(), 60_000);
  if (!recoveredReceipt) {
    transactionRebroadcast = true;
    const serializedTransaction = serializeTransactionResponse(pausedTransaction);
    try {
      await ethers.provider.broadcastTransaction(serializedTransaction);
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : String(error);
      if (!message.includes("already known")) {
        throw error;
      }
    }
    recoveredReceipt = await withTimeout(
      ethers.provider.waitForTransaction(pausedTransaction.hash),
      180_000,
    );
  }
  const recoveryConfirmationMs = performance.now() - recoveryStarted;
  if (!recoveredReceipt || recoveredReceipt.status !== 1) {
    throw new Error("Pending settlement did not commit after the quorum was restored");
  }

  const finalHeight = await ethers.provider.getBlockNumber();
  const finalStates = await Promise.all(tokens.map(({ qid }) => settlement.tokens(qid)));
  const reserveInvariantHolds =
    (await settlement.accountedReserve()) === (await settlement.totalReserve());
  if (finalStates.some((token) => Number(token.state) !== 4) || !reserveInvariantHolds) {
    throw new Error("Final contract state failed after validator recovery");
  }

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(
    outputFile,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        besuVersion: await ethers.provider.send("web3_clientVersion", []),
        chainId: network.chainId.toString(),
        validatorCount,
        toleratedFaultCount,
        blockPeriodSeconds: configuration.blockPeriodSeconds,
        requestTimeoutSeconds: configuration.requestTimeoutSeconds,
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
        baselineHeight,
        withinFaultThreshold: {
          stoppedValidators: toleratedUnavailable,
          observationLimitMs: WITHIN_THRESHOLD_COMMIT_TIMEOUT_MS,
          committed: true,
          confirmationMs: toleratedFaultsMs,
          transactionHash: toleratedFaultsReceipt.hash,
          blockNumber: toleratedFaultsReceipt.blockNumber,
        },
        belowQuorum: {
          additionallyStoppedValidator: quorumBreakingValidator,
          totalUnavailableValidators: toleratedFaultCount + 1,
          observationWindowMs: 6_000,
          blockHeightAtStart: pauseWindowStartBlock,
          blockHeightAtEnd: pauseWindowEndBlock,
          blockProductionPaused: pauseWindowStartBlock === pauseWindowEndBlock,
          settlementObservationMs: pausedObservationMs,
          committedDuringObservation: false,
        },
        recoveredQuorum: {
          restartedValidator: quorumBreakingValidator,
          blockProductionResumed: true,
          firstCommittedBlockAfterRestart: resumedBlock.blockNumber,
          blockProductionRecoveryMs: resumedBlock.elapsedMs,
          transactionRebroadcast,
          pendingSettlementCommitted: true,
          confirmationMsAfterRestart: recoveryConfirmationMs,
          transactionHash: recoveredReceipt.hash,
          blockNumber: recoveredReceipt.blockNumber,
        },
        finalHeight,
        reserveInvariantHolds,
      },
      null,
      2,
    ),
  );
  console.log(fs.readFileSync(outputFile, "utf8"));
} finally {
  for (const service of [...stoppedServices].reverse()) {
    compose("start", service);
  }
}
