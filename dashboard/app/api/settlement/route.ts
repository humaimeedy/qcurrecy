import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  Contract,
  ContractFactory,
  HDNodeWallet,
  JsonRpcProvider,
  Wallet,
  id,
  isHexString,
} from "ethers";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const RPC_URL = process.env.QCURRENCY_HARDHAT_RPC ?? "http://127.0.0.1:8545";
const TOKEN_VALUE = BigInt(100_000);
const TOTAL_RESERVE = BigInt(1_000_000);
const MAX_RECIPIENTS = 256;
const MAX_PARTICIPANTS = MAX_RECIPIENTS + 1;

type PreparedPayload = {
  token_id: string;
  preparation_commitment: string;
  token_size: number;
  recipient_count: number;
  route_width: number;
  total_quantum_states: number;
  gamma_detection: number;
  gamma_error: number;
  minimum_check_count: number;
};

type VerificationPayload = {
  recipient: number;
  detected_count: number;
  check_count: number;
  error_count: number;
  minimum_block_detected_count: number;
  minimum_block_check_count: number;
  maximum_block_error_ppm: number;
  accepted: boolean;
  evidence_hash: string;
};

type PrepareSettlementRequest = {
  action: "prepare";
  participant_count: number;
  holder_index: number;
  recipient_indices: number[];
  prepared: PreparedPayload;
};

type RedeemSettlementRequest = {
  action: "redeem";
  session_id: string;
  selected_recipient: number;
  verification: VerificationPayload;
};

type SettlementSession = {
  provider: JsonRpcProvider;
  settlement: Contract;
  recipients: HDNodeWallet[];
  prepared: PreparedPayload;
  policyHash: string;
  chainId: bigint;
  participantCount: number;
  holderIndex: number;
  recipientParticipantIndices: number[];
  issuer: string;
  holder: string;
  contractAddress: string;
  initialTransactionHashes: Record<string, string | undefined>;
  initialGas: Record<string, string | undefined>;
};

declare global {
  var qcurrencySettlementSessions: Map<string, SettlementSession> | undefined;
}

const sessions =
  globalThis.qcurrencySettlementSessions ??
  (globalThis.qcurrencySettlementSessions = new Map<string, SettlementSession>());

function requireInteger(value: unknown, name: string, minimum: number, maximum: number) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(`${name} must be an integer in [${minimum}, ${maximum}].`);
  }
  return value;
}

function validatePrepared(prepared: PreparedPayload) {
  if (!prepared) {
    throw new Error("A prepared-token record is required.");
  }
  const recipientCount = requireInteger(
    prepared.recipient_count,
    "recipient_count",
    2,
    MAX_RECIPIENTS,
  );
  const tokenSize = requireInteger(prepared.token_size, "token_size", 1, 1_000_000);
  const routeWidth = Math.ceil(Math.log2(recipientCount));
  if (prepared.route_width !== routeWidth) {
    throw new Error("The prepared route width does not match the recipient count.");
  }
  if (prepared.total_quantum_states !== routeWidth * tokenSize) {
    throw new Error("The prepared total-state count is inconsistent.");
  }
  if (
    !isHexString(prepared.token_id, 32) ||
    !isHexString(prepared.preparation_commitment, 32)
  ) {
    throw new Error("Token and preparation commitments must be bytes32 values.");
  }
  return { recipientCount, tokenSize };
}

function validateVerification(
  session: SettlementSession,
  selectedRecipient: number,
  verification: VerificationPayload,
) {
  const recipientCount = session.prepared.recipient_count;
  requireInteger(selectedRecipient, "selected_recipient", 0, recipientCount - 1);
  if (
    !verification ||
    verification.recipient !== selectedRecipient ||
    !verification.accepted
  ) {
    throw new Error("Only an accepted certificate for the selected recipient can settle.");
  }
  if (!isHexString(verification.evidence_hash, 32)) {
    throw new Error("The evidence commitment must be a bytes32 value.");
  }
}

async function loadArtifact() {
  const artifactPath = path.resolve(
    process.cwd(),
    "..",
    "hardhat",
    "artifacts",
    "contracts",
    "QCurrencySettlement.sol",
    "QCurrencySettlement.json",
  );
  return JSON.parse(await readFile(artifactPath, "utf8"));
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

export async function GET() {
  try {
    const provider = new JsonRpcProvider(RPC_URL);
    const network = await provider.getNetwork();
    return NextResponse.json({
      status: "online",
      rpc: RPC_URL,
      chain_id: network.chainId.toString(),
      active_sessions: sessions.size,
    });
  } catch {
    return NextResponse.json(
      {
        status: "offline",
        rpc: RPC_URL,
        detail: "Start the local Hardhat node on port 8545.",
      },
      { status: 503 },
    );
  }
}

async function prepareSettlement(
  prepared: PreparedPayload,
  participantCountInput: number,
  holderIndexInput: number,
  recipientIndicesInput: number[],
) {
  const { recipientCount, tokenSize } = validatePrepared(prepared);
  const participantCount = requireInteger(
    participantCountInput,
    "participant_count",
    3,
    MAX_PARTICIPANTS,
  );
  const holderIndex = requireInteger(
    holderIndexInput,
    "holder_index",
    0,
    participantCount - 1,
  );
  if (!Array.isArray(recipientIndicesInput)) {
    throw new Error("recipient_indices must be an ordered array.");
  }
  const recipientParticipantIndices = recipientIndicesInput.map(
    (participantIndex) =>
      requireInteger(
        participantIndex,
        "recipient participant index",
        0,
        participantCount - 1,
      ),
  );
  if (
    recipientParticipantIndices.length !== recipientCount ||
    recipientCount < 2 ||
    recipientCount > MAX_RECIPIENTS
  ) {
    throw new Error(
      "The selected participant recipients must match the prepared recipient count.",
    );
  }
  if (
    new Set(recipientParticipantIndices).size !==
      recipientParticipantIndices.length ||
    recipientParticipantIndices.includes(holderIndex)
  ) {
    throw new Error(
      "Recipient participants must be unique and distinct from the holder.",
    );
  }
  const provider = new JsonRpcProvider(RPC_URL);
  const network = await provider.getNetwork();
  const [admin, issuer, qps] = await Promise.all(
    [0, 1, 2].map((index) => provider.getSigner(index)),
  );
  const participantWallets = Array.from({ length: participantCount }, () =>
    Wallet.createRandom(),
  );
  const holder = participantWallets[holderIndex];
  const issuerAddress = await issuer.getAddress();
  const holderAddress = holder.address;
  const artifact = await loadArtifact();
  const factory = new ContractFactory(artifact.abi, artifact.bytecode, admin);
  const settlement = (await factory.deploy()) as Contract;
  const deploymentReceipt = await settlement.deploymentTransaction()?.wait();
  await settlement.waitForDeployment();
  const contractAddress = await settlement.getAddress();

  const recipients = recipientParticipantIndices.map(
    (participantIndex) => participantWallets[participantIndex],
  );
  const recipientAddresses = recipients.map((recipient) => recipient.address);
  const issuerRoleReceipt = await (
    await settlement.grantRole(await settlement.ISSUER_ROLE(), issuerAddress)
  ).wait();
  const qpsRoleReceipt = await (
    await settlement.grantRole(await settlement.QPS_ROLE(), await qps.getAddress())
  ).wait();
  const onboardReceipt = await (
    await settlement.onboardRecipients(recipientAddresses)
  ).wait();
  const issuerSettlement = settlement.connect(issuer) as Contract;
  const qpsSettlement = settlement.connect(qps) as Contract;
  const depositReceipt = await (
    await issuerSettlement.depositReserve({ value: TOTAL_RESERVE })
  ).wait();

  const latestBlock = await provider.getBlock("latest");
  if (!latestBlock) {
    throw new Error("The Hardhat node did not return its latest block.");
  }
  const policyHash = id(
    `qcurrency-p${participantCount}-h${holderIndex}-r${recipientParticipantIndices.join("-")}-j${recipientCount}-m${prepared.route_width}-n${tokenSize}-v3`,
  );
  const createReceipt = await (
    await issuerSettlement.createPreparingToken(
      prepared.token_id,
      holderAddress,
      TOKEN_VALUE,
      latestBlock.timestamp + 600,
      300,
      60,
      tokenSize,
      Math.round(prepared.gamma_detection * 1_000_000),
      prepared.minimum_check_count,
      Math.round(prepared.gamma_error * 1_000_000),
      policyHash,
      prepared.preparation_commitment,
      recipientAddresses,
    )
  ).wait();
  const activateReceipt = await (
    await qpsSettlement.activateToken(
      prepared.token_id,
      prepared.preparation_commitment,
    )
  ).wait();

  const sessionId = randomUUID();
  sessions.set(sessionId, {
    provider,
    settlement,
    recipients,
    prepared,
    policyHash,
    chainId: network.chainId,
    participantCount,
    holderIndex,
    recipientParticipantIndices,
    issuer: issuerAddress,
    holder: holderAddress,
    contractAddress,
    initialTransactionHashes: {
      deployment: deploymentReceipt?.hash,
      issuer_role: issuerRoleReceipt?.hash,
      qps_role: qpsRoleReceipt?.hash,
      onboard: onboardReceipt?.hash,
      deposit: depositReceipt?.hash,
      create: createReceipt?.hash,
      activate: activateReceipt?.hash,
    },
    initialGas: {
      deployment: deploymentReceipt?.gasUsed.toString(),
      onboard: onboardReceipt?.gasUsed.toString(),
      deposit: depositReceipt?.gasUsed.toString(),
      create: createReceipt?.gasUsed.toString(),
      activate: activateReceipt?.gasUsed.toString(),
    },
  });

  const token = await settlement.tokens(prepared.token_id);
  return {
    session_id: sessionId,
    execution_environment: "local Hardhat node",
    chain_id: network.chainId.toString(),
    contract_address: contractAddress,
    state: Number(token.state),
    state_name: "READY",
    recipient_count: recipientCount,
    route_width: prepared.route_width,
    token_size_per_block: tokenSize,
    total_quantum_states: prepared.total_quantum_states,
    participant_count: participantCount,
    reserve_locked: TOKEN_VALUE.toString(),
    total_reserve: (await settlement.totalReserve()).toString(),
    issuer_address: issuerAddress,
    holder_index: holderIndex,
    holder_address: holderAddress,
    recipient_bindings: recipientAddresses.map((address, label) => ({
      label,
      participant_index: recipientParticipantIndices[label],
      address,
    })),
    issuer_available_reserve: (
      await settlement.availableReserve(issuerAddress)
    ).toString(),
    issuer_encumbered_reserve: (
      await settlement.encumberedReserve(issuerAddress)
    ).toString(),
    transaction_hashes: sessions.get(sessionId)!.initialTransactionHashes,
    gas: sessions.get(sessionId)!.initialGas,
  };
}

async function redeemSettlement(
  sessionId: string,
  selectedRecipient: number,
  verification: VerificationPayload,
) {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new Error("The settlement session is missing or already completed.");
  }
  validateVerification(session, selectedRecipient, verification);
  const {
    settlement,
    recipients,
    prepared,
    policyHash,
    chainId,
    participantCount,
    holderIndex,
    recipientParticipantIndices,
    issuer,
    holder,
    contractAddress,
  } = session;
  const token = await settlement.tokens(prepared.token_id);
  const recipientAddresses = recipients.map((recipient) => recipient.address);
  const domain = {
    name: "QCurrencySettlement",
    version: "3",
    chainId,
    verifyingContract: contractAddress,
  };
  const certificateFor = (label: number) => ({
    qid: prepared.token_id,
    holder,
    recipientLabel: label,
    recipient: recipientAddresses[label],
    nonce: BigInt(label + 1),
    policyHash,
    evidenceHash:
      label === selectedRecipient
        ? verification.evidence_hash
        : id(`rejected-alternative-${prepared.token_id}-${label}`),
    detectedCount: verification.detected_count,
    errorCount: verification.error_count,
    checkCount: verification.check_count,
    minimumBlockDetectedCount: verification.minimum_block_detected_count,
    minimumBlockCheckCount: verification.minimum_block_check_count,
    maximumBlockErrorPpm: verification.maximum_block_error_ppm,
    accepted: true,
    presentedAt: Number(token.activatedAt),
    validUntil: Number(token.submissionCutoff),
  });

  const selectedCertificate = certificateFor(selectedRecipient);
  const selectedSignature = await recipients[selectedRecipient].signTypedData(
    domain,
    certificateTypes,
    selectedCertificate,
  );
  const redeemReceipt = await (
    await settlement.redeemWithCertificate(
      selectedCertificate,
      selectedSignature,
    )
  ).wait();

  const rejectedAlternativeLabels: number[] = [];
  for (let label = 0; label < prepared.recipient_count; label += 1) {
    if (label === selectedRecipient) continue;
    const certificate = certificateFor(label);
    const signature = await recipients[label].signTypedData(
      domain,
      certificateTypes,
      certificate,
    );
    try {
      await settlement.redeemWithCertificate.staticCall(certificate, signature);
    } catch {
      rejectedAlternativeLabels.push(label);
    }
  }

  const [
    finalToken,
    totalReserve,
    accountedReserve,
    selectedBalance,
    issuerAvailableReserve,
    issuerEncumberedReserve,
  ] =
    await Promise.all([
      settlement.tokens(prepared.token_id),
      settlement.totalReserve(),
      settlement.accountedReserve(),
      settlement.availableReserve(recipientAddresses[selectedRecipient]),
      settlement.availableReserve(issuer),
      settlement.encumberedReserve(issuer),
    ]);
  const allAlternativesRejected =
    rejectedAlternativeLabels.length === prepared.recipient_count - 1;
  if (!allAlternativesRejected || totalReserve !== accountedReserve) {
    throw new Error("The canonical-settlement invariants did not hold.");
  }
  sessions.delete(sessionId);

  return {
    execution_environment: "local Hardhat node",
    chain_id: chainId.toString(),
    contract_address: contractAddress,
    participant_count: participantCount,
    issuer_address: issuer,
    holder_index: holderIndex,
    holder_address: holder,
    selected_recipient_participant_index:
      recipientParticipantIndices[selectedRecipient],
    recipient_bindings: recipientAddresses.map((address, label) => ({
      label,
      participant_index: recipientParticipantIndices[label],
      address,
    })),
    selected_recipient: selectedRecipient,
    selected_recipient_address: recipientAddresses[selectedRecipient],
    recipient_count: prepared.recipient_count,
    rejected_alternative_labels: rejectedAlternativeLabels,
    all_alternatives_rejected: allAlternativesRejected,
    final_state: Number(finalToken.state),
    final_state_name: "REDEEMED",
    total_reserve: totalReserve.toString(),
    accounted_reserve: accountedReserve.toString(),
    reserve_invariant_holds: totalReserve === accountedReserve,
    selected_recipient_balance: selectedBalance.toString(),
    issuer_available_reserve: issuerAvailableReserve.toString(),
    issuer_encumbered_reserve: issuerEncumberedReserve.toString(),
    token_value: TOKEN_VALUE.toString(),
    transaction_hashes: {
      ...session.initialTransactionHashes,
      redeem: redeemReceipt?.hash,
    },
    gas: {
      ...session.initialGas,
      redeem: redeemReceipt?.gasUsed.toString(),
    },
  };
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as
      | PrepareSettlementRequest
      | RedeemSettlementRequest;
    if (payload.action === "prepare") {
      return NextResponse.json(
        await prepareSettlement(
          payload.prepared,
          payload.participant_count,
          payload.holder_index,
          payload.recipient_indices,
        ),
      );
    }
    if (payload.action === "redeem") {
      return NextResponse.json(
        await redeemSettlement(
          payload.session_id,
          payload.selected_recipient,
          payload.verification,
        ),
      );
    }
    throw new Error("Settlement action must be `prepare` or `redeem`.");
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Settlement execution failed.";
    const hardhatOffline =
      message.includes("ECONNREFUSED") ||
      message.includes("connect") ||
      message.includes("failed to detect network");
    return NextResponse.json(
      {
        error: hardhatOffline
          ? "The local Hardhat node is offline. Run `pnpm hardhat node` in experiments/hardhat."
          : message,
      },
      { status: hardhatOffline ? 503 : 400 },
    );
  }
}
