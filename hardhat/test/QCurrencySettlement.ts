import { expect } from "chai";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const { ethers, networkHelpers } = await hre.network.create();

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

async function fixture() {
  const [
    admin,
    issuer,
    qps,
    holder,
    recipient0,
    recipient1,
    recipient2,
    recipient3,
    recipient4,
    outsider,
  ] = await ethers.getSigners();
  const recipients = [recipient0, recipient1, recipient2, recipient3, recipient4];
  const settlement = await ethers.deployContract("QCurrencySettlement");
  await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address);
  await settlement.grantRole(await settlement.QPS_ROLE(), qps.address);
  await settlement.onboardRecipients(recipients.map((recipient) => recipient.address));
  await settlement.connect(issuer).depositReserve({ value: 1_000_000n });
  return {
    settlement,
    admin,
    issuer,
    qps,
    holder,
    recipients,
    outsider,
  };
}

async function prepareAndActivate(
  context: Awaited<ReturnType<typeof fixture>>,
  qid: string,
  tokenRecipients = context.recipients.slice(0, 2).map((recipient) => recipient.address),
  tokenSize = 1024,
) {
  const block = await ethers.provider.getBlock("latest");
  const now = Number(block!.timestamp);
  const policyHash = ethersLibrary.id("qt1m-policy-v3");
  const preparationCommitment = ethersLibrary.id(`preparation-${qid}`);
  await context.settlement.connect(context.issuer).createPreparingToken(
    qid,
    context.holder.address,
    100_000n,
    now + 100,
    100,
    30,
    tokenSize,
    750_000,
    tokenSize === 1024 ? 162 : 33,
    80_000,
    policyHash,
    preparationCommitment,
    tokenRecipients,
  );
  await context.settlement.connect(context.qps).activateToken(qid, preparationCommitment);
  const token = await context.settlement.tokens(qid);
  return {
    now,
    policyHash,
    activatedAt: Number(token.activatedAt),
    expiresAt: Number(token.expiresAt),
    submissionCutoff: Number(token.submissionCutoff),
    routeWidth: Number(token.routeWidth),
    recipientCount: Number(token.recipientCount),
  };
}

async function signedCertificate(
  context: Awaited<ReturnType<typeof fixture>>,
  qid: string,
  recipientLabel: number,
  recipient: { address: string },
  signer: { signTypedData: Function },
  nonce: bigint,
  policyHash: string,
  presentedAt: number,
  validUntil: number,
  routeWidth = 1,
) {
  const network = await ethers.provider.getNetwork();
  const domain = {
    name: "QCurrencySettlement",
    version: "3",
    chainId: network.chainId,
    verifyingContract: await context.settlement.getAddress(),
  };
  const certificate = {
    qid,
    holder: context.holder.address,
    recipientLabel,
    recipient: recipient.address,
    nonce,
    policyHash,
    evidenceHash: ethersLibrary.id(`evidence-${nonce}`),
    detectedCount: 900 * routeWidth,
    errorCount: 2 * routeWidth,
    checkCount: 400 * routeWidth,
    minimumBlockDetectedCount: 900,
    minimumBlockCheckCount: 400,
    maximumBlockErrorPpm: 5_000,
    accepted: true,
    presentedAt,
    validUntil,
  };
  const signature = await signer.signTypedData(domain, certificateTypes, certificate);
  return { certificate, signature, domain };
}

describe("QCurrencySettlement", function () {
  it("preserves reserve accounting through preparation, activation, and redemption", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-reserve");
    const prepared = await prepareAndActivate(context, qid);
    expect(await context.settlement.totalAvailableReserve()).to.equal(900_000n);
    expect(await context.settlement.totalEncumberedReserve()).to.equal(100_000n);

    const signed = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      1n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    await expect(context.settlement.redeemWithCertificate(signed.certificate, signed.signature))
      .to.emit(context.settlement, "TokenRedeemed")
      .withArgs(qid, 0, context.recipients[0].address, signed.certificate.evidenceHash);
    expect(await context.settlement.availableReserve(context.recipients[0].address)).to.equal(
      100_000n,
    );
    expect(await context.settlement.totalEncumberedReserve()).to.equal(0n);
    expect(await context.settlement.accountedReserve()).to.equal(
      await context.settlement.totalReserve(),
    );
  });

  it("binds five one-byte labels to the ordered token recipient set", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-five-labels");
    const prepared = await prepareAndActivate(
      context,
      qid,
      context.recipients.map((recipient) => recipient.address),
    );
    expect(prepared.recipientCount).to.equal(5);
    expect(prepared.routeWidth).to.equal(3);
    for (let label = 0; label < 5; label += 1) {
      expect(await context.settlement.tokenRecipientByLabel(qid, label)).to.equal(
        context.recipients[label].address,
      );
    }
  });

  it("rejects certificate replay", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-replay");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      7n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    await context.settlement.redeemWithCertificate(signed.certificate, signed.signature);
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("token not redeemable");
  });

  it("settles one of five recipients and rejects the remaining four", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-five-conflict");
    const prepared = await prepareAndActivate(
      context,
      qid,
      context.recipients.map((recipient) => recipient.address),
    );
    const certificates = await Promise.all(
      context.recipients.map((recipient, label) =>
        signedCertificate(
          context,
          qid,
          label,
          recipient,
          recipient,
          BigInt(10 + label),
          prepared.policyHash,
          prepared.activatedAt,
          prepared.submissionCutoff,
          prepared.routeWidth,
        ),
      ),
    );

    await context.settlement.redeemWithCertificate(
      certificates[3].certificate,
      certificates[3].signature,
    );
    for (const label of [0, 1, 2, 4]) {
      await expect(
        context.settlement.redeemWithCertificate(
          certificates[label].certificate,
          certificates[label].signature,
        ),
      ).to.be.revertedWith("token not redeemable");
      expect(await context.settlement.availableReserve(context.recipients[label].address)).to.equal(
        0n,
      );
    }
    expect(await context.settlement.availableReserve(context.recipients[3].address)).to.equal(
      100_000n,
    );
  });

  it("rejects a recipient label/address substitution", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-label-address");
    const prepared = await prepareAndActivate(
      context,
      qid,
      context.recipients.map((recipient) => recipient.address),
    );
    const substituted = await signedCertificate(
      context,
      qid,
      1,
      context.recipients[4],
      context.recipients[4],
      18n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    await expect(
      context.settlement.redeemWithCertificate(
        substituted.certificate,
        substituted.signature,
      ),
    ).to.be.revertedWith("recipient label/address mismatch");
  });

  it("releases encumbered reserve only after the submission cutoff", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-expiry");
    const prepared = await prepareAndActivate(context, qid);
    await networkHelpers.time.increaseTo(prepared.submissionCutoff + 1);
    await context.settlement.releaseExpired(qid);
    expect(await context.settlement.availableReserve(context.issuer.address)).to.equal(1_000_000n);
    expect(await context.settlement.totalEncumberedReserve()).to.equal(0n);
    expect(await context.settlement.accountedReserve()).to.equal(
      await context.settlement.totalReserve(),
    );
  });

  it("rejects insufficient reserve and excessive per-block verification error", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const block = await ethers.provider.getBlock("latest");
    const now = Number(block!.timestamp);
    await expect(
      context.settlement.connect(context.issuer).createPreparingToken(
        ethersLibrary.id("too-large"),
        context.holder.address,
        2_000_000n,
        now + 100,
        100,
        30,
        1024,
        750_000,
        162,
        80_000,
        ethersLibrary.id("policy"),
        ethersLibrary.id("prep"),
        context.recipients.slice(0, 2).map((recipient) => recipient.address),
      ),
    ).to.be.revertedWith("insufficient reserve");

    const qid = ethersLibrary.id("qid-error");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      19n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    signed.certificate.maximumBlockErrorPpm = 80_001;
    signed.signature = await context.recipients[0].signTypedData(
      signed.domain,
      certificateTypes,
      signed.certificate,
    );
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("error threshold exceeded");
  });

  it("enforces every block's detection and minimum-check thresholds", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-thresholds");
    const prepared = await prepareAndActivate(context, qid);
    const belowCheckMinimum = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      21n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    belowCheckMinimum.certificate.minimumBlockCheckCount = 161;
    belowCheckMinimum.signature = await context.recipients[0].signTypedData(
      belowCheckMinimum.domain,
      certificateTypes,
      belowCheckMinimum.certificate,
    );
    await expect(
      context.settlement.redeemWithCertificate(
        belowCheckMinimum.certificate,
        belowCheckMinimum.signature,
      ),
    ).to.be.revertedWith("check set below minimum");

    const belowDetectionMinimum = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      22n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    belowDetectionMinimum.certificate.minimumBlockDetectedCount = 767;
    belowDetectionMinimum.signature = await context.recipients[0].signTypedData(
      belowDetectionMinimum.domain,
      certificateTypes,
      belowDetectionMinimum.certificate,
    );
    await expect(
      context.settlement.redeemWithCertificate(
        belowDetectionMinimum.certificate,
        belowDetectionMinimum.signature,
      ),
    ).to.be.revertedWith("detection threshold not met");
  });

  it("enforces the token-specific recipient set", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-token-recipient");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      2,
      context.recipients[2],
      context.recipients[2],
      31n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("recipient label not eligible");
  });

  it("requires the label-bound recipient to sign", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-recipient-signature");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.outsider,
      41n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("invalid recipient signature");
  });

  it("binds presentation time to the recipient signature", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-presentation-time-signature");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      42n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    signed.certificate.presentedAt = prepared.activatedAt + 1;
    await networkHelpers.time.increaseTo(signed.certificate.presentedAt);
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("invalid recipient signature");
  });

  it("rejects a certificate presented after token expiry", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-presentation-after-expiry");
    const prepared = await prepareAndActivate(context, qid);
    const late = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      43n,
      prepared.policyHash,
      prepared.expiresAt + 1,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );
    await networkHelpers.time.increaseTo(prepared.expiresAt + 1);
    await expect(
      context.settlement.redeemWithCertificate(late.certificate, late.signature),
    ).to.be.revertedWith("presentation outside valid window");
  });

  it("keeps reserve encumbered on revocation and settles a timely certificate", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-revoked-prior");
    const prepared = await prepareAndActivate(context, qid);
    const acceptedBeforeRevocation = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      51n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
      prepared.routeWidth,
    );

    const block = await ethers.provider.getBlock("latest");
    const effectiveAt = Number(block!.timestamp) + 31;
    await context.settlement.connect(context.issuer).revokeReady(qid, effectiveAt);
    const revoked = await context.settlement.tokens(qid);
    expect(revoked.state).to.equal(6n);
    expect(revoked.revocationAt).to.equal(effectiveAt);
    expect(await context.settlement.totalEncumberedReserve()).to.equal(100_000n);

    await context.settlement.redeemWithCertificate(
      acceptedBeforeRevocation.certificate,
      acceptedBeforeRevocation.signature,
    );
    expect(await context.settlement.availableReserve(context.recipients[0].address)).to.equal(
      100_000n,
    );
  });

  it("honors a certificate presented during the revocation-notice interval", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-revocation-notice");
    const prepared = await prepareAndActivate(context, qid);
    const block = await ethers.provider.getBlock("latest");
    const effectiveAt = Number(block!.timestamp) + 31;
    await context.settlement.connect(context.issuer).revokeReady(qid, effectiveAt);
    const revoked = await context.settlement.tokens(qid);
    const duringNotice = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      57n,
      prepared.policyHash,
      effectiveAt - 1,
      Number(revoked.submissionCutoff),
      prepared.routeWidth,
    );
    await networkHelpers.time.increaseTo(effectiveAt - 1);
    await context.settlement.redeemWithCertificate(
      duringNotice.certificate,
      duringNotice.signature,
    );
    expect(await context.settlement.availableReserve(context.recipients[0].address)).to.equal(
      100_000n,
    );
  });

  it("rejects a revocation schedule shorter than the token policy", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-short-revocation-notice");
    await prepareAndActivate(context, qid);
    const block = await ethers.provider.getBlock("latest");
    await expect(
      context.settlement
        .connect(context.issuer)
        .revokeReady(qid, Number(block!.timestamp) + 10),
    ).to.be.revertedWith("revocation notice too short");
  });

  it("rejects post-revocation presentation and later releases reserve", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-revoked-late");
    const prepared = await prepareAndActivate(context, qid);
    const block = await ethers.provider.getBlock("latest");
    const effectiveAt = Number(block!.timestamp) + 31;
    await context.settlement.connect(context.issuer).revokeReady(qid, effectiveAt);
    const revoked = await context.settlement.tokens(qid);
    const late = await signedCertificate(
      context,
      qid,
      0,
      context.recipients[0],
      context.recipients[0],
      61n,
      prepared.policyHash,
      Number(revoked.presentationCutoff) + 1,
      Number(revoked.submissionCutoff),
      prepared.routeWidth,
    );
    await networkHelpers.time.increaseTo(Number(revoked.presentationCutoff) + 1);
    await expect(
      context.settlement.redeemWithCertificate(late.certificate, late.signature),
    ).to.be.revertedWith("presentation outside valid window");

    await networkHelpers.time.increaseTo(Number(revoked.submissionCutoff) + 1);
    await context.settlement.releaseExpired(qid);
    expect(await context.settlement.totalEncumberedReserve()).to.equal(0n);
    expect(await context.settlement.availableReserve(context.issuer.address)).to.equal(1_000_000n);
  });

  it("rejects a token policy containing more than 256 recipients", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const block = await ethers.provider.getBlock("latest");
    const repeated = Array.from({ length: 257 }, () => context.recipients[0].address);
    await expect(
      context.settlement.connect(context.issuer).createPreparingToken(
        ethersLibrary.id("qid-too-many"),
        context.holder.address,
        100_000n,
        Number(block!.timestamp) + 100,
        100,
        30,
        128,
        750_000,
        33,
        80_000,
        ethersLibrary.id("policy"),
        ethersLibrary.id("prep"),
        repeated,
      ),
    ).to.be.revertedWith("recipient count outside [2,256]");
  });
});
