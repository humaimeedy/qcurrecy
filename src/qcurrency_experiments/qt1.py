from __future__ import annotations

from dataclasses import dataclass
import hashlib
from math import ceil

import numpy as np
from numpy.typing import NDArray
from scipy.stats import binom

from .aer_calibration import CalibrationProfile

Bits = NDArray[np.int8]
MAX_RECIPIENTS = 256


def route_width_for_recipient_count(recipient_count: int) -> int:
    """Return the number of binary QT1 blocks needed for ``recipient_count`` labels."""
    if not 2 <= recipient_count <= MAX_RECIPIENTS:
        raise ValueError(f"recipient_count must be in [2, {MAX_RECIPIENTS}]")
    return (recipient_count - 1).bit_length()


def recipient_bits(recipient: int, route_width: int) -> Bits:
    """Encode a one-byte recipient label as a big-endian binary vector."""
    if not 1 <= route_width <= 8:
        raise ValueError("route_width must be in [1, 8]")
    if not 0 <= recipient < 1 << route_width:
        raise ValueError("recipient label does not fit the routing width")
    return np.asarray(
        [(recipient >> shift) & 1 for shift in reversed(range(route_width))],
        dtype=np.int8,
    )


@dataclass(frozen=True)
class PreparedPresentation:
    """Immutable multi-recipient QT1 Stage-I transcript.

    Each row is an independent binary QT1 block.  A token eligible for ``J``
    recipients uses ``M = ceil(log2(J))`` rows of ``N`` states.  Stage I fixes
    the holder outcomes and private selection vector; the recipient label is
    selected only in Stage II.
    """

    prep_basis: Bits
    prep_bit: Bits
    detected: NDArray[np.bool_]
    outcomes: Bits
    routing_mask: Bits
    selection_secret: int
    recipient_count: int

    @property
    def route_width(self) -> int:
        return int(self.prep_bit.shape[0])

    @property
    def token_size(self) -> int:
        """Security block size N."""
        return int(self.prep_bit.shape[1])

    @property
    def total_quantum_states(self) -> int:
        return int(self.prep_bit.size)

    def preparation_commitment(self) -> str:
        return preparation_commitment(
            self.prep_basis,
            self.prep_bit,
            self.detected,
            self.outcomes,
            self.routing_mask,
            self.recipient_count,
        )

    def route(self, recipient: int) -> "Presentation":
        """Apply Stage II once the holder selects one eligible recipient."""
        if not 0 <= recipient < self.recipient_count:
            raise ValueError("recipient is outside the token's eligible label set")
        return Presentation(
            prep_basis=self.prep_basis,
            prep_bit=self.prep_bit,
            detected=self.detected,
            outcomes=self.outcomes,
            routing_mask=self.routing_mask,
            routing_vector=recipient ^ self.selection_secret,
            recipient_count=self.recipient_count,
        )


@dataclass(frozen=True)
class Presentation:
    prep_basis: Bits
    prep_bit: Bits
    detected: NDArray[np.bool_]
    outcomes: Bits
    routing_mask: Bits
    routing_vector: int
    recipient_count: int

    @property
    def route_width(self) -> int:
        return int(self.prep_bit.shape[0])

    @property
    def token_size(self) -> int:
        """Security block size N."""
        return int(self.prep_bit.shape[1])

    @property
    def total_quantum_states(self) -> int:
        return int(self.prep_bit.size)

    def preparation_commitment(self) -> str:
        return preparation_commitment(
            self.prep_basis,
            self.prep_bit,
            self.detected,
            self.outcomes,
            self.routing_mask,
            self.recipient_count,
        )

    def evidence_hash(self, recipient: int) -> str:
        if not 0 <= recipient < self.recipient_count:
            raise ValueError("recipient is outside the token's eligible label set")
        digest = hashlib.sha256()
        digest.update(b"QCurrency-QT1M-recipient-evidence-v1")
        digest.update(self.recipient_count.to_bytes(2, "big"))
        digest.update(self.route_width.to_bytes(1, "big"))
        digest.update(self.token_size.to_bytes(8, "big"))
        digest.update(recipient.to_bytes(1, "big"))
        digest.update(bytes.fromhex(self.preparation_commitment()[2:]))
        for array in (
            self.detected.astype(np.int8),
            self.outcomes,
            self.routing_mask,
        ):
            digest.update(array.tobytes(order="C"))
        digest.update(self.routing_vector.to_bytes(1, "big"))
        return "0x" + digest.hexdigest()


@dataclass(frozen=True)
class Verification:
    recipient: int
    recipient_count: int
    route_width: int
    token_size: int
    total_quantum_states: int
    detected_count: int
    check_count: int
    minimum_check_count: int
    error_count: int
    error_rate: float
    minimum_block_detected_count: int
    minimum_block_check_count: int
    maximum_block_error_rate: float
    maximum_block_error_ppm: int
    block_detected_counts: tuple[int, ...]
    block_check_counts: tuple[int, ...]
    block_error_counts: tuple[int, ...]
    block_error_rates: tuple[float, ...]
    detection_pass: bool
    check_set_pass: bool
    error_pass: bool
    accepted: bool


def _validate_transcript_shapes(
    prep_basis: Bits,
    prep_bit: Bits,
    detected: NDArray[np.bool_],
    outcomes: Bits,
    routing_mask: Bits,
) -> tuple[int, int]:
    shapes = {
        prep_basis.shape,
        prep_bit.shape,
        detected.shape,
        outcomes.shape,
        routing_mask.shape,
    }
    if len(shapes) != 1 or prep_bit.ndim != 2:
        raise ValueError("preparation arrays must share a two-dimensional (M, N) shape")
    route_width, token_size = prep_bit.shape
    if not 1 <= route_width <= 8 or token_size <= 0:
        raise ValueError("invalid preparation dimensions")
    return int(route_width), int(token_size)


def preparation_commitment(
    prep_basis: Bits,
    prep_bit: Bits,
    detected: NDArray[np.bool_],
    outcomes: Bits,
    routing_mask: Bits,
    recipient_count: int,
) -> str:
    route_width, token_size = _validate_transcript_shapes(
        prep_basis,
        prep_bit,
        detected,
        outcomes,
        routing_mask,
    )
    if route_width != route_width_for_recipient_count(recipient_count):
        raise ValueError("recipient count and routing width disagree")
    digest = hashlib.sha256()
    digest.update(b"QCurrency-QT1M-preparation-v1")
    digest.update(recipient_count.to_bytes(2, "big"))
    digest.update(route_width.to_bytes(1, "big"))
    digest.update(token_size.to_bytes(8, "big"))
    for array in (
        prep_basis,
        prep_bit,
        detected.astype(np.int8),
        outcomes,
        routing_mask,
    ):
        digest.update(array.tobytes(order="C"))
    return "0x" + digest.hexdigest()


def routing_commitment(
    token_id: str,
    preparation_hash: str,
    routing_vector: int,
    route_width: int,
) -> str:
    """Bind the recipient-blind one-byte Stage-II instruction.

    The recipient label is excluded.  The QPS receives ``c = b xor z`` for the
    ``M`` active bits and distributes the same vector to recipient agents.
    """
    if not 1 <= route_width <= 8:
        raise ValueError("route_width must be in [1, 8]")
    if not 0 <= routing_vector < 1 << route_width:
        raise ValueError("routing_vector does not fit the active routing width")
    digest = hashlib.sha256()
    digest.update(b"QCurrency-QT1M-blind-one-time-routing-v1")
    digest.update(token_id.encode("ascii"))
    digest.update(preparation_hash.encode("ascii"))
    digest.update(route_width.to_bytes(1, "big"))
    digest.update(routing_vector.to_bytes(1, "big"))
    return "0x" + digest.hexdigest()


def derive_minimum_check_count(
    token_size: int,
    gamma_detection: float,
    maximum_shortfall_probability: float,
) -> int:
    """Instantiate the per-block n_min threshold at the policy detection floor."""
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
    random_values = rng.random(prep_bit.shape)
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
    recipient_count: int = 2,
    targeted_pair: tuple[int, int] | None = None,
) -> PreparedPresentation:
    """Execute multi-recipient QT1 Stage I."""
    if token_size <= 0:
        raise ValueError("token_size must be positive")
    if not 0.0 <= detection_probability <= 1.0:
        raise ValueError("detection_probability must be in [0, 1]")

    route_width = route_width_for_recipient_count(recipient_count)
    shape = (route_width, token_size)
    prep_basis = rng.integers(0, 2, shape, dtype=np.int8)
    prep_bit = rng.integers(0, 2, shape, dtype=np.int8)
    detected = rng.random(shape) < detection_probability
    selection_secret = int(rng.integers(0, 1 << route_width))
    selection_bits = recipient_bits(selection_secret, route_width)[:, np.newaxis]

    if mode == "honest":
        holder_basis = rng.integers(0, 2, shape, dtype=np.int8)
        outcomes = _sample_outcomes(prep_basis, prep_bit, holder_basis, profile, rng)
        routing_mask = np.bitwise_xor(holder_basis, selection_bits).astype(np.int8)
    elif mode == "breidbart":
        measurement = np.full(shape, 2, dtype=np.int8)
        outcomes = _sample_outcomes(prep_basis, prep_bit, measurement, profile, rng)
        routing_mask = rng.integers(0, 2, shape, dtype=np.int8)
    elif mode == "random":
        outcomes = rng.integers(0, 2, shape, dtype=np.int8)
        routing_mask = rng.integers(0, 2, shape, dtype=np.int8)
    elif mode == "adjacent":
        if targeted_pair is None:
            raise ValueError("adjacent mode requires a targeted recipient pair")
        first, second = targeted_pair
        if not 0 <= first < recipient_count or not 0 <= second < recipient_count:
            raise ValueError("targeted recipients must be eligible")
        if first == second or (first ^ second).bit_count() != 1:
            raise ValueError("adjacent mode requires labels at Hamming distance one")
        first_bits = recipient_bits(first, route_width)
        second_bits = recipient_bits(second, route_width)
        differing_blocks = first_bits != second_bits
        measurement = rng.integers(0, 2, shape, dtype=np.int8)
        measurement[differing_blocks, :] = 2
        outcomes = _sample_outcomes(prep_basis, prep_bit, measurement, profile, rng)
        routing_mask = rng.integers(0, 2, shape, dtype=np.int8)
        routing_mask[~differing_blocks, :] = np.bitwise_xor(
            measurement[~differing_blocks, :],
            selection_bits[~differing_blocks, :],
        )
    else:
        raise ValueError(f"unsupported presentation mode: {mode}")

    return PreparedPresentation(
        prep_basis=prep_basis,
        prep_bit=prep_bit,
        detected=detected,
        outcomes=outcomes,
        routing_mask=routing_mask,
        selection_secret=selection_secret,
        recipient_count=recipient_count,
    )


def make_presentation(
    token_size: int,
    detection_probability: float,
    profile: CalibrationProfile,
    rng: np.random.Generator,
    mode: str = "honest",
    intended_recipient: int = 0,
    recipient_count: int = 2,
    targeted_pair: tuple[int, int] | None = None,
) -> Presentation:
    """Generate one fixed transcript and route it to one of ``recipient_count`` labels."""
    prepared = prepare_presentation(
        token_size,
        detection_probability,
        profile,
        rng,
        mode,
        recipient_count,
        targeted_pair,
    )
    return prepared.route(intended_recipient)


def verify(
    presentation: Presentation,
    recipient: int,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
) -> Verification:
    if not 0 <= recipient < presentation.recipient_count:
        raise ValueError("recipient is outside the token's eligible label set")
    if not 0.0 <= gamma_detection <= 1.0 or not 0.0 <= gamma_error <= 1.0:
        raise ValueError("thresholds must be in [0, 1]")
    if not 1 <= minimum_check_count <= presentation.token_size:
        raise ValueError("minimum_check_count must be in [1, token_size]")

    label = recipient_bits(recipient, presentation.route_width)[:, np.newaxis]
    route = recipient_bits(
        presentation.routing_vector,
        presentation.route_width,
    )[:, np.newaxis]
    effective_basis = np.bitwise_xor(
        np.bitwise_xor(presentation.routing_mask, label),
        route,
    )
    check_mask = presentation.detected & (effective_basis == presentation.prep_basis)

    block_detected = np.count_nonzero(presentation.detected, axis=1).astype(int)
    block_checked = np.count_nonzero(check_mask, axis=1).astype(int)
    block_errors = np.count_nonzero(
        (presentation.outcomes != presentation.prep_bit) & check_mask,
        axis=1,
    ).astype(int)
    block_error_rates = np.divide(
        block_errors,
        block_checked,
        out=np.ones(block_errors.shape, dtype=float),
        where=block_checked > 0,
    )
    block_error_ppm = np.asarray(
        [
            (int(errors) * 1_000_000 + int(checked) - 1) // int(checked)
            if checked
            else 1_000_000
            for errors, checked in zip(block_errors, block_checked)
        ],
        dtype=int,
    )

    detection_pass = bool(
        np.all(block_detected >= gamma_detection * presentation.token_size)
    )
    check_set_pass = bool(np.all(block_checked >= minimum_check_count))
    error_pass = bool(np.all(block_error_rates <= gamma_error))
    detected_count = int(np.sum(block_detected))
    check_count = int(np.sum(block_checked))
    error_count = int(np.sum(block_errors))

    return Verification(
        recipient=recipient,
        recipient_count=presentation.recipient_count,
        route_width=presentation.route_width,
        token_size=presentation.token_size,
        total_quantum_states=presentation.total_quantum_states,
        detected_count=detected_count,
        check_count=check_count,
        minimum_check_count=minimum_check_count,
        error_count=error_count,
        error_rate=error_count / check_count if check_count else 1.0,
        minimum_block_detected_count=int(np.min(block_detected)),
        minimum_block_check_count=int(np.min(block_checked)),
        maximum_block_error_rate=float(np.max(block_error_rates)),
        maximum_block_error_ppm=int(np.max(block_error_ppm)),
        block_detected_counts=tuple(int(value) for value in block_detected),
        block_check_counts=tuple(int(value) for value in block_checked),
        block_error_counts=tuple(int(value) for value in block_errors),
        block_error_rates=tuple(float(value) for value in block_error_rates),
        detection_pass=detection_pass,
        check_set_pass=check_set_pass,
        error_pass=error_pass,
        accepted=detection_pass and check_set_pass and error_pass,
    )
