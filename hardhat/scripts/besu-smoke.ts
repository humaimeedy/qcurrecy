import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const GAS_LIMITS = {
  deployment: 8_000_000n,
  grantRole: 200_000n,
  onboardRecipients: 2_000_000n,
  depositReserve: 200_000n,
  createPreparingToken: 1_000_000n,
  activateToken: 200_000n,
  redeemWithCertificate: 500_000n,
};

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
const [admin, issuer, qps, holder, recipient0, recipient1] = signers;
const adminWithNonce = new ethersLibrary.NonceManager(admin);
const issuerWithNonce = new ethersLibrary.NonceManager(issuer);
const qpsWithNonce = new ethersLibrary.NonceManager(qps);

async function confirmed<T extends { wait: () => Promise<any> }>(operation: Promise<T>) {
  const started = performance.now();
  const transaction = await operation;
  const submitted = performance.now();
  const receipt = await transaction.wait();
  return {
    receipt,
    submissionMs: submitted - started,
    confirmationMs: performance.now() - submitted,
    totalMs: performance.now() - started,
  };
}

const clientVersion = await ethers.provider.send("web3_clientVersion", []);
const validatorAddresses = await ethers.provider.send("qbft_getValidatorsByBlockNumber", [
  "latest",
]);
const runtimeConfiguration = JSON.parse(
  fs.readFileSync(path.resolve("..", "besu", "runtime", "experiment-config.json"), "utf8"),
);
const peerCount = Number.parseInt(await ethers.provider.send("net_peerCount", []), 16);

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
  await settlement.onboardRecipients([recipient0.address, recipient1.address], {
    gasLimit: GAS_LIMITS.onboardRecipients,
  })
).wait();
const deposit = await confirmed(
  settlement.connect(issuerWithNonce).depositReserve({
    value: 1_000_000n,
    gasLimit: GAS_LIMITS.depositReserve,
  }),
);

const block = await getLatestCommittedBlock();
const qid = ethersLibrary.id(`besu-smoke-${Date.now()}`);
const policyHash = ethersLibrary.id("qt1-besu-smoke-policy");
const preparationCommitment = ethersLibrary.id(`besu-preparation-${Date.now()}`);
const create = await confirmed(
  settlement.connect(issuerWithNonce).createPreparingToken(
    qid,
    holder.address,
    100_000n,
    Number(block.timestamp) + 600,
    600,
    30,
    2048,
    750_000,
    707,
    80_000,
    policyHash,
    preparationCommitment,
    [recipient0.address, recipient1.address],
    { gasLimit: GAS_LIMITS.createPreparingToken },
  ),
);
const activate = await confirmed(
  settlement.connect(qpsWithNonce).activateToken(qid, preparationCommitment, {
    gasLimit: GAS_LIMITS.activateToken,
  }),
);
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

const certificate = {
  qid,
  holder: holder.address,
  recipientLabel: 1,
  recipient: recipient1.address,
  nonce: 1n,
  policyHash,
  evidenceHash: ethersLibrary.id("besu-smoke-evidence"),
  detectedCount: 1874,
  errorCount: 2,
  checkCount: 963,
  minimumBlockDetectedCount: 1874,
  minimumBlockCheckCount: 963,
  maximumBlockErrorPpm: 2077,
  accepted: true,
  presentedAt: Number(token.activatedAt),
  validUntil: Number(token.submissionCutoff),
};
const signature = await recipient1.signTypedData(
  {
    name: "QCurrencySettlement",
    version: "3",
    chainId: network.chainId,
    verifyingContract: await settlement.getAddress(),
  },
  certificateTypes,
  certificate,
);
const redeem = await confirmed(
  settlement.redeemWithCertificate(certificate, signature, {
    gasLimit: GAS_LIMITS.redeemWithCertificate,
  }),
);

const totalReserve = await settlement.totalReserve();
const accountedReserve = await settlement.accountedReserve();
const finalToken = await settlement.tokens(qid);
const output = {
  executionEnvironment: "local multi-process Besu QBFT network",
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
  deploymentMs,
  transactionMetrics: {
    depositReserve: deposit,
    createPreparingToken: create,
    activateToken: activate,
    redeemWithCertificate: redeem,
  },
  finalState: Number(finalToken.state),
  reserveInvariant: {
    totalReserve: totalReserve.toString(),
    accountedReserve: accountedReserve.toString(),
    holds: totalReserve === accountedReserve,
  },
};

if (output.finalState !== 4 || !output.reserveInvariant.holds) {
  throw new Error("Besu smoke-test invariants failed");
}

const outputPath = path.resolve(
  "..",
  "outputs",
  "processed",
  `besu_smoke_validators${validatorAddresses.length}.json`,
);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(
  outputPath,
  JSON.stringify(
    output,
    (_, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  ),
);
console.log(JSON.stringify(output, null, 2));
