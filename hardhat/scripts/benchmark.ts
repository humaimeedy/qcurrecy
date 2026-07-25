import fs from "node:fs";
import path from "node:path";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const { ethers } = await hre.network.create();
const [admin, issuer, qps, holder, recipient] = await ethers.getSigners();
const settlement = await ethers.deployContract("QCurrencySettlement");
await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address);
await settlement.grantRole(await settlement.QPS_ROLE(), qps.address);
await settlement.grantRole(await settlement.VERIFIER_ROLE(), recipient.address);
await settlement.setRecipientEligibility(recipient.address, true);
const deposit = await settlement.connect(issuer).depositReserve({ value: 1_000_000n });
const depositReceipt = await deposit.wait();

const block = await ethers.provider.getBlock("latest");
const now = Number(block!.timestamp);
const qid = ethersLibrary.id("benchmark-qid");
const policyHash = ethersLibrary.id("qt1-policy-v2");
const commitment = ethersLibrary.id("benchmark-preparation");
const create = await settlement.connect(issuer).createPreparingToken(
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
  commitment,
  [recipient.address],
);
const createReceipt = await create.wait();
const activate = await settlement.connect(qps).activateToken(qid, commitment);
const activateReceipt = await activate.wait();
const token = await settlement.tokens(qid);

const network = await ethers.provider.getNetwork();
const certificate = {
  qid,
  holder: holder.address,
  recipient: recipient.address,
  nonce: 1n,
  policyHash,
  evidenceHash: ethersLibrary.id("benchmark-evidence"),
  detectedCount: 1874,
  errorCount: 2,
  checkCount: 963,
  accepted: true,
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
const redeem = await settlement.redeemWithCertificate(certificate, signature);
const redeemReceipt = await redeem.wait();

const output = {
  hardhat: hre.version,
  chainId: network.chainId.toString(),
  gas: {
    depositReserve: depositReceipt!.gasUsed.toString(),
    createPreparingToken: createReceipt!.gasUsed.toString(),
    activateToken: activateReceipt!.gasUsed.toString(),
    redeemWithCertificate: redeemReceipt!.gasUsed.toString(),
  },
  reserveInvariant: {
    totalReserve: (await settlement.totalReserve()).toString(),
    accountedReserve: (await settlement.accountedReserve()).toString(),
    holds: (await settlement.totalReserve()) === (await settlement.accountedReserve()),
  },
};

const outputPath = path.resolve("..", "outputs", "processed", "hardhat_benchmark.json");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2), "utf8");
console.log(JSON.stringify(output, null, 2));
