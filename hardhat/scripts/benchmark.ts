import fs from "node:fs";
import path from "node:path";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const RECIPIENT_COUNTS = [2, 3, 5, 7] as const;
const TOKEN_SIZE = 2048;
const TOKEN_VALUE = 100_000n;

const { ethers } = await hre.network.create();
const signers = await ethers.getSigners();
const [admin, issuer, qps, holder] = signers;
const recipients = signers.slice(4, 11);

const settlement = await ethers.deployContract("QCurrencySettlement");
await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address);
await settlement.grantRole(await settlement.QPS_ROLE(), qps.address);
await settlement.onboardRecipients(recipients.map((recipient) => recipient.address));

const deposit = await settlement
  .connect(issuer)
  .depositReserve({ value: TOKEN_VALUE * BigInt(RECIPIENT_COUNTS.length) });
const depositReceipt = await deposit.wait();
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

const gasByRecipientCount: Record<string, object> = {};

for (const recipientCount of RECIPIENT_COUNTS) {
  const routeWidth = Math.ceil(Math.log2(recipientCount));
  const selectedLabel = recipientCount - 1;
  const selectedRecipient = recipients[selectedLabel];
  const latestBlock = await ethers.provider.getBlock("latest");
  const now = Number(latestBlock!.timestamp);
  const qid = ethersLibrary.id(`benchmark-qid-j${recipientCount}`);
  const policyHash = ethersLibrary.id(`qt1-multi-recipient-policy-j${recipientCount}`);
  const commitment = ethersLibrary.id(`benchmark-preparation-j${recipientCount}`);

  const create = await settlement.connect(issuer).createPreparingToken(
    qid,
    holder.address,
    TOKEN_VALUE,
    now + 100,
    100,
    30,
    TOKEN_SIZE,
    750_000,
    707,
    80_000,
    policyHash,
    commitment,
    recipients.slice(0, recipientCount).map((recipient) => recipient.address),
  );
  const createReceipt = await create.wait();
  const activate = await settlement.connect(qps).activateToken(qid, commitment);
  const activateReceipt = await activate.wait();
  const token = await settlement.tokens(qid);

  const certificate = {
    qid,
    holder: holder.address,
    recipientLabel: selectedLabel,
    recipient: selectedRecipient.address,
    nonce: BigInt(recipientCount),
    policyHash,
    evidenceHash: ethersLibrary.id(`benchmark-evidence-j${recipientCount}`),
    detectedCount: 1874 * routeWidth,
    errorCount: 2 * routeWidth,
    checkCount: 963 * routeWidth,
    minimumBlockDetectedCount: 1874,
    minimumBlockCheckCount: 963,
    maximumBlockErrorPpm: 2077,
    accepted: true,
    presentedAt: Number(token.activatedAt),
    validUntil: Number(token.submissionCutoff),
  };
  const signature = await selectedRecipient.signTypedData(
    {
      name: "QCurrencySettlement",
      version: "3",
      chainId: network.chainId,
      verifyingContract: await settlement.getAddress(),
    },
    certificateTypes,
    certificate,
  );
  const redeem = await settlement.redeemWithCertificate(certificate, signature);
  const redeemReceipt = await redeem.wait();

  gasByRecipientCount[String(recipientCount)] = {
    recipientCount,
    routeWidth,
    tokenSizePerBlock: TOKEN_SIZE,
    totalQuantumStates: routeWidth * TOKEN_SIZE,
    selectedLabel,
    createPreparingToken: createReceipt!.gasUsed.toString(),
    activateToken: activateReceipt!.gasUsed.toString(),
    redeemWithCertificate: redeemReceipt!.gasUsed.toString(),
  };
}

const totalReserve = await settlement.totalReserve();
const accountedReserve = await settlement.accountedReserve();
const output = {
  hardhat: hre.version,
  chainId: network.chainId.toString(),
  executionEnvironment: "local Hardhat simulated permissioned settlement",
  recipientCounts: RECIPIENT_COUNTS,
  defaultRecipientCount: 2,
  maximumRecipientCount: 256,
  gas: {
    depositReserve: depositReceipt!.gasUsed.toString(),
    byRecipientCount: gasByRecipientCount,
  },
  reserveInvariant: {
    totalReserve: totalReserve.toString(),
    accountedReserve: accountedReserve.toString(),
    holds: totalReserve === accountedReserve,
  },
};

const outputPath = path.resolve("..", "outputs", "processed", "hardhat_benchmark.json");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2), "utf8");
console.log(JSON.stringify(output, null, 2));
