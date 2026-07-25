from __future__ import annotations

from dataclasses import dataclass
import hashlib
from math import ceil

import numpy as np
from numpy.typing import NDArray
from scipy.stats import binom

from .aer_calibration import CalibrationProfile

Bits = NDArray[np.int8]


@dataclass(frozen=True)
class PreparedPresentation:
    """Immutable QT1 Stage-I preparation and holder-measurement transcript.

    The routing mask is fixed during Stage I, while the recipient-dependent
    routing bit is deliberately absent.  This preserves QT1's ability to select
    the presentation point after the quantum measurements have completed.
    """

    prep_basis: Bits
    prep_bit: Bits
    detected: NDArray[np.bool_]
    outcomes: Bits
    routing_mask: Bits
    selection_secret: int

    @property
    def token_size(self) -> int:
        return int(self.prep_bit.size)

    def preparation_commitment(self) -> str:
        return preparation_commitment(
            self.prep_basis,
            self.prep_bit,
            self.detected,
            self.outcomes,
            self.routing_mask,
        )

    def route(self, recipient: int) -> "Presentation":
        """Apply QT1 Stage II once the holder has selected a recipient."""
        if recipient not in (0, 1):
            raise ValueError("recipient must be 0 or 1")
        return Presentation(
            prep_basis=self.prep_basis,
            prep_bit=self.prep_bit,
            detected=self.detected,
            outcomes=self.outcomes,
            routing_mask=self.routing_mask,
            routing_bit=recipient ^ self.selection_secret,
        )


@dataclass(frozen=True)
class Presentation:
    prep_basis: Bits
    prep_bit: Bits
    detected: NDArray[np.bool_]
    outcomes: Bits
    routing_mask: Bits
    routing_bit: int

    @property
    def token_size(self) -> int:
        return int(self.prep_bit.size)

    def preparation_commitment(self) -> str:
        return preparation_commitment(
            self.prep_basis,
            self.prep_bit,
            self.detected,
            self.outcomes,
            self.routing_mask,
        )

    def evidence_hash(self, recipient: int) -> str:
        if recipient not in (0, 1):
            raise ValueError("recipient must be 0 or 1")
        digest = hashlib.sha256()
        digest.update(b"QCurrency-QT1-recipient-evidence-v1")
        digest.update(self.token_size.to_bytes(8, "big"))
        digest.update(recipient.to_bytes(1, "big"))
        digest.update(bytes.fromhex(self.preparation_commitment()[2:]))
        for array in (
            self.detected.astype(np.int8),
            self.outcomes,
            self.routing_mask,
        ):
            digest.update(array.tobytes())
        digest.update(self.routing_bit.to_bytes(1, "big"))
        return "0x" + digest.hexdigest()


@dataclass(frozen=True)
class Verification:
    recipient: int
    detected_count: int
    check_count: int
    minimum_check_count: int
    error_count: int
    error_rate: float
    detection_pass: bool
    check_set_pass: bool
    accepted: bool


def preparation_commitment(
    prep_basis: Bits,
    prep_bit: Bits,
    detected: NDArray[np.bool_],
    outcomes: Bits,
    routing_mask: Bits,
) -> str:
    sizes = {
        prep_basis.size,
        prep_bit.size,
        detected.size,
        outcomes.size,
        routing_mask.size,
    }
    if len(sizes) != 1:
        raise ValueError("preparation arrays must have the same size")
    digest = hashlib.sha256()
    digest.update(b"QCurrency-QT1-preparation-v2")
    digest.update(int(prep_bit.size).to_bytes(8, "big"))
    for array in (
        prep_basis,
        prep_bit,
        detected.astype(np.int8),
        outcomes,
        routing_mask,
    ):
        digest.update(array.tobytes())
    return "0x" + digest.hexdigest()


def routing_commitment(
    token_id: str,
    preparation_hash: str,
    routing_bit: int,
) -> str:
    """Bind the blind Stage-II instruction accepted by the QPS.

    The recipient label is deliberately excluded.  In QT1 the holder sends
    only c = b xor z to the issuer, and the issuer forwards that same blind bit
    to both recipient agents.  Including the one-bit recipient label would let
    the issuer test both candidates and defeat recipient-choice privacy.
    """
    if routing_bit not in (0, 1):
        raise ValueError("routing_bit must be 0 or 1")
    digest = hashlib.sha256()
    digest.update(b"QCurrency-QT1-blind-one-time-routing-v2")
    digest.update(token_id.encode("ascii"))
    digest.update(preparation_hash.encode("ascii"))
    digest.update(routing_bit.to_bytes(1, "big"))
    return "0x" + digest.hexdigest()


def derive_minimum_check_count(
    token_size: int,
    gamma_detection: float,
    maximum_shortfall_probability: float,
) -> int:
    """Instantiate n_min from the worst detection count allowed by policy.

    Conditional on d detected positions, independent BB84 basis selection puts
    each position into an honest recipient's check set with probability 1/2.
    The returned threshold is the largest n_min for which
    Pr[Binomial(ceil(gamma_detection*N), 1/2) < n_min] does not exceed the
    configured honest-shortfall probability.
    """
    if token_size <= 0:
        raise ValueError("token_size must be positive")
    if not 0.0 < gamma_detection <= 1.0:
        raise ValueError("gamma_detection must be in (0, 1]")
    if not 0.0 < maximum_shortfall_probability < 1.0:
        raise ValueError("maximum_shortfall_probability must be in (0, 1)")

    minimum_detections = ceil(gamma_detection * token_size)
    candidate = max(
        1,
        int(binom.ppf(maximum_shortfall_probability, minimum_detections, 0.5)),
    )
    while (
        candidate > 1
        and binom.cdf(candidate - 1, minimum_detections, 0.5)
        > maximum_shortfall_probability
    ):
        candidate -= 1
    while (
        candidate < minimum_detections
        and binom.cdf(candidate, minimum_detections, 0.5)
        <= maximum_shortfall_probability
    ):
        candidate += 1
    return candidate


def _sample_outcomes(
    prep_basis: Bits,
    prep_bit: Bits,
    measurement: Bits,
    profile: CalibrationProfile,
    rng: np.random.Generator,
) -> Bits:
    random_values = rng.random(prep_bit.size)
    output = np.empty_like(prep_bit)
    for basis in (0, 1):
        for bit in (0, 1):
            for measure in (0, 1, 2):
                mask = (prep_basis == basis) & (prep_bit == bit) & (measurement == measure)
                if np.any(mask):
                    correct = random_values[mask] < profile.p_correct(basis, bit, measure)
                    output[mask] = np.where(correct, bit, 1 - bit)
    return output


def prepare_presentation(
    token_size: int,
    detection_probability: float,
    profile: CalibrationProfile,
    rng: np.random.Generator,
    mode: str = "honest",
) -> PreparedPresentation:
    """Execute QT1 Stage I and return an immutable measured transcript."""
    if token_size <= 0:
        raise ValueError("token_size must be positive")
    if not 0.0 <= detection_probability <= 1.0:
        raise ValueError("detection_probability must be in [0, 1]")

    prep_basis = rng.integers(0, 2, token_size, dtype=np.int8)
    prep_bit = rng.integers(0, 2, token_size, dtype=np.int8)
    detected = rng.random(token_size) < detection_probability

    if mode == "honest":
        holder_basis = rng.integers(0, 2, token_size, dtype=np.int8)
        outcomes = _sample_outcomes(prep_basis, prep_bit, holder_basis, profile, rng)
        selection_secret = int(rng.integers(0, 2))
        routing_mask = np.bitwise_xor(holder_basis, selection_secret).astype(np.int8)
    elif mode == "breidbart":
        measurement = np.full(token_size, 2, dtype=np.int8)
        outcomes = _sample_outcomes(prep_basis, prep_bit, measurement, profile, rng)
        routing_mask = rng.integers(0, 2, token_size, dtype=np.int8)
        selection_secret = int(rng.integers(0, 2))
    elif mode == "random":
        outcomes = rng.integers(0, 2, token_size, dtype=np.int8)
        routing_mask = rng.integers(0, 2, token_size, dtype=np.int8)
        selection_secret = int(rng.integers(0, 2))
    else:
        raise ValueError(f"unsupported presentation mode: {mode}")

    return PreparedPresentation(
        prep_basis=prep_basis,
        prep_bit=prep_bit,
        detected=detected,
        outcomes=outcomes,
        routing_mask=routing_mask,
        selection_secret=selection_secret,
    )


def make_presentation(
    token_size: int,
    detection_probability: float,
    profile: CalibrationProfile,
    rng: np.random.Generator,
    mode: str = "honest",
    intended_recipient: int = 0,
) -> Presentation:
    """Generate one fixed QT1 transcript and route it to one recipient.

    Direct simulations use the returned presentation at both endpoints to
    evaluate conflicting acceptance under one common routing instruction.
    """
    prepared = prepare_presentation(
        token_size,
        detection_probability,
        profile,
        rng,
        mode,
    )
    return prepared.route(intended_recipient)


def verify(
    presentation: Presentation,
    recipient: int,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
) -> Verification:
    if recipient not in (0, 1):
        raise ValueError("recipient must be 0 or 1")
    if not 0.0 <= gamma_detection <= 1.0 or not 0.0 <= gamma_error <= 1.0:
        raise ValueError("thresholds must be in [0, 1]")
    if not 1 <= minimum_check_count <= presentation.token_size:
        raise ValueError("minimum_check_count must be in [1, token_size]")
    effective_basis = np.bitwise_xor(
        np.bitwise_xor(presentation.routing_mask, recipient), presentation.routing_bit
    )
    check_mask = presentation.detected & (effective_basis == presentation.prep_basis)
    detected_count = int(np.count_nonzero(presentation.detected))
    check_count = int(np.count_nonzero(check_mask))
    error_count = int(np.count_nonzero(presentation.outcomes[check_mask] != presentation.prep_bit[check_mask]))
    error_rate = error_count / check_count if check_count else 1.0
    detection_pass = detected_count >= gamma_detection * presentation.token_size
    check_set_pass = check_count >= minimum_check_count
    accepted = detection_pass and check_set_pass and error_rate <= gamma_error
    return Verification(
        recipient=recipient,
        detected_count=detected_count,
        check_count=check_count,
        minimum_check_count=minimum_check_count,
        error_count=error_count,
        error_rate=error_rate,
        detection_pass=detection_pass,
        check_set_pass=check_set_pass,
        accepted=accepted,
    )
