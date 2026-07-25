import { expect } from "chai";
import hre from "hardhat";
import { ethers as ethersLibrary } from "ethers";

const { ethers, networkHelpers } = await hre.network.create();

const certificateTypes = {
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

async function fixture() {
  const [admin, issuer, qps, holder, recipient0, recipient1, outsider] =
    await ethers.getSigners();
  const settlement = await ethers.deployContract("QCurrencySettlement");
  await settlement.grantRole(await settlement.ISSUER_ROLE(), issuer.address);
  await settlement.grantRole(await settlement.QPS_ROLE(), qps.address);
  await settlement.grantRole(await settlement.VERIFIER_ROLE(), recipient0.address);
  await settlement.grantRole(await settlement.VERIFIER_ROLE(), recipient1.address);
  await settlement.setRecipientEligibility(recipient0.address, true);
  await settlement.setRecipientEligibility(recipient1.address, true);
  await settlement.connect(issuer).depositReserve({ value: 1_000_000n });
  return {
    settlement,
    admin,
    issuer,
    qps,
    holder,
    recipient0,
    recipient1,
    outsider,
  };
}

async function prepareAndActivate(
  context: Awaited<ReturnType<typeof fixture>>,
  qid: string,
  tokenRecipients = [context.recipient0.address, context.recipient1.address],
) {
  const block = await ethers.provider.getBlock("latest");
  const now = Number(block!.timestamp);
  const policyHash = ethersLibrary.id("qt1-policy-v2");
  const preparationCommitment = ethersLibrary.id(`preparation-${qid}`);
  await context.settlement.connect(context.issuer).createPreparingToken(
    qid,
    context.holder.address,
    100_000n,
    now + 100,
    100,
    30,
    1024,
    750_000,
    162,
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
  };
}

async function signedCertificate(
  context: Awaited<ReturnType<typeof fixture>>,
  qid: string,
  recipient: { address: string },
  signer: { signTypedData: Function },
  nonce: bigint,
  policyHash: string,
  presentedAt: number,
  validUntil: number,
) {
  const network = await ethers.provider.getNetwork();
  const domain = {
    name: "QCurrencySettlement",
    version: "2",
    chainId: network.chainId,
    verifyingContract: await context.settlement.getAddress(),
  };
  const certificate = {
    qid,
    holder: context.holder.address,
    recipient: recipient.address,
    nonce,
    policyHash,
    evidenceHash: ethersLibrary.id(`evidence-${nonce}`),
    detectedCount: 900,
    errorCount: 2,
    checkCount: 400,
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
      context.recipient0,
      context.recipient0,
      1n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    await expect(context.settlement.redeemWithCertificate(signed.certificate, signed.signature))
      .to.emit(context.settlement, "TokenRedeemed")
      .withArgs(qid, context.recipient0.address, signed.certificate.evidenceHash);
    expect(await context.settlement.availableReserve(context.recipient0.address)).to.equal(100_000n);
    expect(await context.settlement.totalEncumberedReserve()).to.equal(0n);
    expect(await context.settlement.accountedReserve()).to.equal(
      await context.settlement.totalReserve(),
    );
  });

  it("rejects certificate replay", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-replay");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      7n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    await context.settlement.redeemWithCertificate(signed.certificate, signed.signature);
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("token not redeemable");
  });

  it("settles only the first of two competing recipient-signed certificates", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-conflict");
    const prepared = await prepareAndActivate(context, qid);
    const first = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      11n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    const second = await signedCertificate(
      context,
      qid,
      context.recipient1,
      context.recipient1,
      12n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    await context.settlement.redeemWithCertificate(first.certificate, first.signature);
    await expect(
      context.settlement.redeemWithCertificate(second.certificate, second.signature),
    ).to.be.revertedWith("token not redeemable");
    expect(await context.settlement.availableReserve(context.recipient0.address)).to.equal(100_000n);
    expect(await context.settlement.availableReserve(context.recipient1.address)).to.equal(0n);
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

  it("rejects insufficient reserve and excessive verification error", async function () {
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
        [context.recipient0.address],
      ),
    ).to.be.revertedWith("insufficient reserve");

    const qid = ethersLibrary.id("qid-error");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      19n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    signed.certificate.errorCount = 33;
    signed.signature = await context.recipient0.signTypedData(
      signed.domain,
      certificateTypes,
      signed.certificate,
    );
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("error threshold exceeded");
  });

  it("enforces the model's detection and minimum-check-set thresholds", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-thresholds");
    const prepared = await prepareAndActivate(context, qid);
    const belowCheckMinimum = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      21n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    belowCheckMinimum.certificate.checkCount = 161;
    belowCheckMinimum.signature = await context.recipient0.signTypedData(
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
      context.recipient0,
      context.recipient0,
      22n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    belowDetectionMinimum.certificate.detectedCount = 767;
    belowDetectionMinimum.signature = await context.recipient0.signTypedData(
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

  it("enforces the token-specific eligible-recipient set", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-token-recipient");
    const prepared = await prepareAndActivate(context, qid, [context.recipient0.address]);
    const signed = await signedCertificate(
      context,
      qid,
      context.recipient1,
      context.recipient1,
      31n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("recipient not eligible for token");
  });

  it("requires the named recipient, not a separate verifier, to sign", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-recipient-signature");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.outsider,
      41n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("invalid recipient signature");
  });

  it("binds the presentation time to the recipient signature", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-presentation-time-signature");
    const prepared = await prepareAndActivate(context, qid);
    const signed = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      42n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );

    signed.certificate.presentedAt = prepared.activatedAt + 1;
    await networkHelpers.time.increaseTo(signed.certificate.presentedAt);
    await expect(
      context.settlement.redeemWithCertificate(signed.certificate, signed.signature),
    ).to.be.revertedWith("invalid recipient signature");
  });

  it("rejects a certificate presented after the token expiry", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-presentation-after-expiry");
    const prepared = await prepareAndActivate(context, qid);
    const late = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      43n,
      prepared.policyHash,
      prepared.expiresAt + 1,
      prepared.submissionCutoff,
    );

    await networkHelpers.time.increaseTo(prepared.expiresAt + 1);
    await expect(
      context.settlement.redeemWithCertificate(late.certificate, late.signature),
    ).to.be.revertedWith("presentation outside valid window");
  });

  it("keeps reserve encumbered on revocation and settles a timely prior certificate", async function () {
    const context = await networkHelpers.loadFixture(fixture);
    const qid = ethersLibrary.id("qid-revoked-prior");
    const prepared = await prepareAndActivate(context, qid);
    const acceptedBeforeRevocation = await signedCertificate(
      context,
      qid,
      context.recipient0,
      context.recipient0,
      51n,
      prepared.policyHash,
      prepared.activatedAt,
      prepared.submissionCutoff,
    );

    const block = await ethers.provider.getBlock("latest");
    const effectiveAt = Number(block!.timestamp) + 31;
    await context.settlement.connect(context.issuer).revokeReady(qid, effectiveAt);
    const revoked = await context.settlement.tokens(qid);
    expect(revoked.state).to.equal(6n);
    expect(revoked.revocationAt).to.equal(effectiveAt);
    expect(await context.settlement.totalEncumberedReserve()).to.equal(100_000n);
    expect(await context.settlement.availableReserve(context.issuer.address)).to.equal(900_000n);

    await context.settlement.redeemWithCertificate(
      acceptedBeforeRevocation.certificate,
      acceptedBeforeRevocation.signature,
    );
    expect(await context.settlement.availableReserve(context.recipient0.address)).to.equal(100_000n);
  });

  it("honors a certificate presented during the scheduled revocation-notice interval", async function () {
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
      context.recipient0,
      context.recipient0,
      57n,
      prepared.policyHash,
      effectiveAt - 1,
      Number(revoked.submissionCutoff),
    );
    await networkHelpers.time.increaseTo(effectiveAt - 1);
    await context.settlement.redeemWithCertificate(
      duringNotice.certificate,
      duringNotice.signature,
    );
    expect(await context.settlement.availableReserve(context.recipient0.address)).to.equal(100_000n);
  });

  it("rejects a revocation schedule that is shorter than the token notice policy", async function () {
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

  it("rejects post-revocation presentation and releases after the revised submission cutoff", async function () {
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
      context.recipient0,
      context.recipient0,
      61n,
      prepared.policyHash,
      Number(revoked.presentationCutoff) + 1,
      Number(revoked.submissionCutoff),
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
});
