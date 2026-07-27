// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract QCurrencySettlement is AccessControl, EIP712, ReentrancyGuard {
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");
    bytes32 public constant QPS_ROLE = keccak256("QPS_ROLE");
    bytes32 public constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");
    uint16 public constant MAX_RECIPIENTS = 256;

    bytes32 private constant CERTIFICATE_TYPEHASH = keccak256(
        "Certificate(bytes32 qid,address holder,uint8 recipientLabel,address recipient,uint256 nonce,bytes32 policyHash,bytes32 evidenceHash,uint32 detectedCount,uint32 errorCount,uint32 checkCount,uint32 minimumBlockDetectedCount,uint32 minimumBlockCheckCount,uint32 maximumBlockErrorPpm,bool accepted,uint64 presentedAt,uint64 validUntil)"
    );

    enum TokenState {
        NONE,
        PREPARING,
        READY,
        CLAIMABLE,
        REDEEMED,
        RELEASED,
        REVOKED
    }

    struct Token {
        address issuer;
        address holder;
        uint128 value;
        uint64 issuedAt;
        uint64 activatedAt;
        uint64 expiresAt;
        uint64 revocationAt;
        uint64 presentationCutoff;
        uint64 submissionCutoff;
        uint64 submissionWindow;
        uint64 revocationNotice;
        uint32 tokenSize;
        uint32 minDetectionPpm;
        uint32 minCheckCount;
        uint32 maxErrorPpm;
        uint16 recipientCount;
        uint8 routeWidth;
        bytes32 policyHash;
        bytes32 preparationCommitment;
        TokenState state;
    }

    struct Certificate {
        bytes32 qid;
        address holder;
        uint8 recipientLabel;
        address recipient;
        uint256 nonce;
        bytes32 policyHash;
        bytes32 evidenceHash;
        uint32 detectedCount;
        uint32 errorCount;
        uint32 checkCount;
        uint32 minimumBlockDetectedCount;
        uint32 minimumBlockCheckCount;
        uint32 maximumBlockErrorPpm;
        bool accepted;
        uint64 presentedAt;
        uint64 validUntil;
    }

    mapping(bytes32 => Token) public tokens;
    mapping(bytes32 => mapping(address => bool)) public tokenEligibleRecipient;
    mapping(bytes32 => mapping(uint8 => address)) public tokenRecipientByLabel;
    mapping(address => uint256) public availableReserve;
    mapping(address => uint256) public encumberedReserve;
    mapping(address => bool) public eligibleRecipient;
    mapping(address => mapping(uint256 => bool)) public usedNonce;

    uint256 public totalReserve;
    uint256 public totalAvailableReserve;
    uint256 public totalEncumberedReserve;

    event ReserveDeposited(address indexed member, uint256 value);
    event ReserveWithdrawn(address indexed member, uint256 value);
    event RecipientEligibilitySet(address indexed recipient, bool eligible);
    event TokenRecipientAuthorized(
        bytes32 indexed qid,
        uint8 indexed recipientLabel,
        address indexed recipient
    );
    event TokenPrepared(
        bytes32 indexed qid,
        address indexed issuer,
        address indexed holder,
        uint256 value,
        uint16 recipientCount,
        uint8 routeWidth,
        uint64 presentationCutoff,
        uint64 submissionCutoff,
        uint64 revocationNotice
    );
    event TokenActivated(bytes32 indexed qid, uint64 activatedAt);
    event TokenClaimable(bytes32 indexed qid, uint64 presentationCutoff, uint64 submissionCutoff);
    event TokenRedeemed(
        bytes32 indexed qid,
        uint8 indexed recipientLabel,
        address indexed recipient,
        bytes32 evidenceHash
    );
    event TokenReleased(bytes32 indexed qid);
    event TokenRevocationScheduled(
        bytes32 indexed qid,
        uint64 effectiveAt,
        uint64 submissionCutoff
    );

    constructor() EIP712("QCurrencySettlement", "3") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    function depositReserve() external payable {
        require(msg.value > 0, "zero deposit");
        availableReserve[msg.sender] += msg.value;
        totalReserve += msg.value;
        totalAvailableReserve += msg.value;
        emit ReserveDeposited(msg.sender, msg.value);
    }

    function withdrawAvailable(uint256 value) external nonReentrant {
        require(value > 0 && availableReserve[msg.sender] >= value, "insufficient available reserve");
        availableReserve[msg.sender] -= value;
        totalReserve -= value;
        totalAvailableReserve -= value;
        (bool sent, ) = payable(msg.sender).call{value: value}("");
        require(sent, "reserve transfer failed");
        emit ReserveWithdrawn(msg.sender, value);
    }

    function setRecipientEligibility(address recipient, bool eligible)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        require(recipient != address(0), "zero recipient");
        eligibleRecipient[recipient] = eligible;
        if (eligible) {
            _grantRole(VERIFIER_ROLE, recipient);
        }
        emit RecipientEligibilitySet(recipient, eligible);
    }

    function onboardRecipients(address[] calldata recipients)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        require(recipients.length > 0 && recipients.length <= MAX_RECIPIENTS, "invalid batch");
        for (uint256 index = 0; index < recipients.length; ++index) {
            address recipient = recipients[index];
            require(recipient != address(0), "zero recipient");
            eligibleRecipient[recipient] = true;
            _grantRole(VERIFIER_ROLE, recipient);
            emit RecipientEligibilitySet(recipient, true);
        }
    }

    function createPreparingToken(
        bytes32 qid,
        address holder,
        uint128 value,
        uint64 expiresAt,
        uint64 submissionWindow,
        uint64 revocationNotice,
        uint32 tokenSize,
        uint32 minDetectionPpm,
        uint32 minCheckCount,
        uint32 maxErrorPpm,
        bytes32 policyHash,
        bytes32 preparationCommitment,
        address[] calldata eligibleRecipients
    ) external onlyRole(ISSUER_ROLE) {
        require(tokens[qid].state == TokenState.NONE, "qid already used");
        require(holder != address(0) && value > 0, "invalid token");
        require(
            expiresAt > block.timestamp && submissionWindow > 0 && revocationNotice > 0,
            "invalid time window"
        );
        require(tokenSize > 0, "empty token");
        require(minDetectionPpm <= 1_000_000, "invalid detection threshold");
        require(minCheckCount > 0 && minCheckCount <= tokenSize, "invalid check threshold");
        require(maxErrorPpm <= 1_000_000, "invalid error threshold");
        require(policyHash != bytes32(0), "empty policy");
        require(preparationCommitment != bytes32(0), "empty preparation commitment");
        require(
            eligibleRecipients.length >= 2 && eligibleRecipients.length <= MAX_RECIPIENTS,
            "recipient count outside [2,256]"
        );
        require(availableReserve[msg.sender] >= value, "insufficient reserve");

        uint64 submissionCutoff = expiresAt + submissionWindow;
        uint8 routeWidth = _routeWidth(eligibleRecipients.length);
        for (uint256 index = 0; index < eligibleRecipients.length; ++index) {
            address recipient = eligibleRecipients[index];
            require(eligibleRecipient[recipient], "globally ineligible recipient");
            require(hasRole(VERIFIER_ROLE, recipient), "recipient lacks verifier role");
            require(!tokenEligibleRecipient[qid][recipient], "duplicate token recipient");
            uint8 recipientLabel = uint8(index);
            tokenEligibleRecipient[qid][recipient] = true;
            tokenRecipientByLabel[qid][recipientLabel] = recipient;
            emit TokenRecipientAuthorized(qid, recipientLabel, recipient);
        }

        availableReserve[msg.sender] -= value;
        encumberedReserve[msg.sender] += value;
        totalAvailableReserve -= value;
        totalEncumberedReserve += value;
        tokens[qid] = Token({
            issuer: msg.sender,
            holder: holder,
            value: value,
            issuedAt: uint64(block.timestamp),
            activatedAt: 0,
            expiresAt: expiresAt,
            revocationAt: 0,
            presentationCutoff: expiresAt,
            submissionCutoff: submissionCutoff,
            submissionWindow: submissionWindow,
            revocationNotice: revocationNotice,
            tokenSize: tokenSize,
            minDetectionPpm: minDetectionPpm,
            minCheckCount: minCheckCount,
            maxErrorPpm: maxErrorPpm,
            recipientCount: uint16(eligibleRecipients.length),
            routeWidth: routeWidth,
            policyHash: policyHash,
            preparationCommitment: preparationCommitment,
            state: TokenState.PREPARING
        });
        emit TokenPrepared(
            qid,
            msg.sender,
            holder,
            value,
            uint16(eligibleRecipients.length),
            routeWidth,
            expiresAt,
            submissionCutoff,
            revocationNotice
        );
    }

    function activateToken(bytes32 qid, bytes32 preparationCommitment)
        external
        onlyRole(QPS_ROLE)
    {
        Token storage token = tokens[qid];
        require(token.state == TokenState.PREPARING, "token not preparing");
        require(block.timestamp <= token.presentationCutoff, "presentation window closed");
        require(
            token.preparationCommitment == preparationCommitment,
            "preparation commitment mismatch"
        );
        token.activatedAt = uint64(block.timestamp);
        token.state = TokenState.READY;
        emit TokenActivated(qid, token.activatedAt);
    }

    function markClaimable(bytes32 qid) external {
        Token storage token = tokens[qid];
        require(token.state == TokenState.READY, "token not ready");
        require(block.timestamp > token.presentationCutoff, "presentation window open");
        require(block.timestamp <= token.submissionCutoff, "submission window closed");
        token.state = TokenState.CLAIMABLE;
        emit TokenClaimable(qid, token.presentationCutoff, token.submissionCutoff);
    }

    function redeemWithCertificate(Certificate calldata certificate, bytes calldata signature)
        external
    {
        Token storage token = tokens[certificate.qid];
        require(
            token.state == TokenState.READY || token.state == TokenState.CLAIMABLE
                || token.state == TokenState.REVOKED,
            "token not redeemable"
        );
        require(certificate.holder == token.holder, "holder mismatch");
        require(certificate.policyHash == token.policyHash, "policy mismatch");
        require(certificate.accepted, "verification rejected");
        require(certificate.recipientLabel < token.recipientCount, "recipient label not eligible");
        require(
            tokenRecipientByLabel[certificate.qid][certificate.recipientLabel]
                == certificate.recipient,
            "recipient label/address mismatch"
        );
        require(
            tokenEligibleRecipient[certificate.qid][certificate.recipient],
            "recipient not eligible for token"
        );
        require(!usedNonce[certificate.recipient][certificate.nonce], "nonce already used");
        require(certificate.evidenceHash != bytes32(0), "empty evidence hash");

        uint256 totalStates = uint256(token.tokenSize) * uint256(token.routeWidth);
        require(
            certificate.detectedCount <= totalStates
                && certificate.checkCount <= certificate.detectedCount
                && certificate.errorCount <= certificate.checkCount,
            "invalid evidence counts"
        );
        require(
            certificate.minimumBlockDetectedCount <= token.tokenSize,
            "invalid block detection count"
        );
        require(
            uint256(certificate.minimumBlockDetectedCount) * 1_000_000
                >= uint256(token.tokenSize) * token.minDetectionPpm,
            "detection threshold not met"
        );
        require(
            certificate.minimumBlockCheckCount >= token.minCheckCount
                && certificate.minimumBlockCheckCount
                    <= certificate.minimumBlockDetectedCount,
            "check set below minimum"
        );
        require(
            certificate.maximumBlockErrorPpm <= token.maxErrorPpm,
            "error threshold exceeded"
        );
        require(
            certificate.presentedAt >= token.activatedAt
                && certificate.presentedAt <= token.presentationCutoff,
            "presentation outside valid window"
        );
        require(certificate.presentedAt <= block.timestamp, "presentation time in future");
        require(certificate.validUntil >= certificate.presentedAt, "invalid certificate validity");
        require(block.timestamp <= token.submissionCutoff, "submission window closed");
        require(block.timestamp <= certificate.validUntil, "certificate expired");

        bytes32 structHash = keccak256(
            abi.encode(
                CERTIFICATE_TYPEHASH,
                certificate.qid,
                certificate.holder,
                certificate.recipientLabel,
                certificate.recipient,
                certificate.nonce,
                certificate.policyHash,
                certificate.evidenceHash,
                certificate.detectedCount,
                certificate.errorCount,
                certificate.checkCount,
                certificate.minimumBlockDetectedCount,
                certificate.minimumBlockCheckCount,
                certificate.maximumBlockErrorPpm,
                certificate.accepted,
                certificate.presentedAt,
                certificate.validUntil
            )
        );
        address signer = ECDSA.recover(_hashTypedDataV4(structHash), signature);
        require(signer == certificate.recipient, "invalid recipient signature");

        usedNonce[certificate.recipient][certificate.nonce] = true;
        token.state = TokenState.REDEEMED;
        encumberedReserve[token.issuer] -= token.value;
        availableReserve[certificate.recipient] += token.value;
        totalEncumberedReserve -= token.value;
        totalAvailableReserve += token.value;
        emit TokenRedeemed(
            certificate.qid,
            certificate.recipientLabel,
            certificate.recipient,
            certificate.evidenceHash
        );
    }

    function releaseFailedPreparation(bytes32 qid) external {
        Token storage token = tokens[qid];
        require(token.state == TokenState.PREPARING, "token not preparing");
        require(msg.sender == token.issuer || hasRole(DEFAULT_ADMIN_ROLE, msg.sender), "not authorized");
        _release(qid, token);
    }

    function releaseExpired(bytes32 qid) external {
        Token storage token = tokens[qid];
        require(
            token.state == TokenState.READY || token.state == TokenState.CLAIMABLE
                || token.state == TokenState.REVOKED,
            "token not releasable"
        );
        require(block.timestamp > token.submissionCutoff, "submission window open");
        _release(qid, token);
    }

    function revokeReady(bytes32 qid, uint64 effectiveAt) external {
        Token storage token = tokens[qid];
        require(token.state == TokenState.READY, "token not ready");
        require(msg.sender == token.issuer, "only issuer");
        require(block.timestamp <= token.presentationCutoff, "presentation window closed");
        require(
            uint256(effectiveAt) >= block.timestamp + token.revocationNotice,
            "revocation notice too short"
        );
        require(effectiveAt <= token.presentationCutoff, "revocation after expiry");

        token.revocationAt = effectiveAt;
        token.presentationCutoff = effectiveAt;
        token.submissionCutoff = effectiveAt + token.submissionWindow;
        token.state = TokenState.REVOKED;
        emit TokenRevocationScheduled(qid, effectiveAt, token.submissionCutoff);
    }

    function accountedReserve() external view returns (uint256) {
        return totalAvailableReserve + totalEncumberedReserve;
    }

    function _routeWidth(uint256 recipientCount) private pure returns (uint8 width) {
        uint256 maximumLabel = recipientCount - 1;
        while (maximumLabel > 0) {
            width += 1;
            maximumLabel >>= 1;
        }
    }

    function _release(bytes32 qid, Token storage token) private {
        token.state = TokenState.RELEASED;
        encumberedReserve[token.issuer] -= token.value;
        availableReserve[token.issuer] += token.value;
        totalEncumberedReserve -= token.value;
        totalAvailableReserve += token.value;
        emit TokenReleased(qid);
    }
}
