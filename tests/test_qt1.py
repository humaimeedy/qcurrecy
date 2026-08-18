from __future__ import annotations

from dataclasses import replace

import numpy as np
import pytest

from qcurrency_experiments.aer_calibration import calibrate_profile
from qcurrency_experiments.qt1 import (
    derive_minimum_check_count,
    make_presentation,
    prepare_presentation,
    route_width_for_recipient_count,
    verify,
)


def test_ideal_honest_five_recipient_presentation_passes_only_intended_label() -> None:
    profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 17)
    presentation = make_presentation(
        4096,
        1.0,
        profile,
        np.random.default_rng(23),
        "honest",
        3,
        5,
    )
    results = [verify(presentation, label, 0.9, 0.01, 1500) for label in range(5)]
    assert results[3].accepted
    assert results[3].error_count == 0
    assert all(not result.accepted for index, result in enumerate(results) if index != 3)
    assert presentation.route_width == 3
    assert presentation.total_quantum_states == 3 * 4096


def test_route_width_uses_one_byte_labels_and_logarithmic_blocks() -> None:
    assert route_width_for_recipient_count(2) == 1
    assert route_width_for_recipient_count(3) == 2
    assert route_width_for_recipient_count(5) == 3
    assert route_width_for_recipient_count(7) == 3
    assert route_width_for_recipient_count(256) == 8


def test_breidbart_calibration_matches_theoretical_probability() -> None:
    profile = calibrate_profile("ideal-test", 30000, 0.0, 0.0, 19)
    expected = np.cos(np.pi / 8.0) ** 2
    measured = np.mean(
        [
            profile.p_correct(basis, bit, 2)
            for basis in (0, 1)
            for bit in (0, 1)
        ]
    )
    assert abs(measured - expected) < 0.015


def test_detection_threshold_requires_every_binary_block() -> None:
    profile = calibrate_profile("ideal-test", 2048, 0.0, 0.0, 29)
    presentation = make_presentation(
        1024,
        0.1,
        profile,
        np.random.default_rng(31),
        "honest",
        0,
        5,
    )
    result = verify(presentation, 0, 0.8, 0.1, 1)
    assert not result.detection_pass
    assert not result.accepted


def test_minimum_check_count_is_enforced_per_block() -> None:
    profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 43)
    presentation = make_presentation(
        1024,
        1.0,
        profile,
        np.random.default_rng(47),
        "honest",
        0,
        5,
    )
    baseline = verify(presentation, 0, 0.9, 0.01, 1)
    exact = verify(
        presentation,
        0,
        0.9,
        0.01,
        baseline.minimum_block_check_count,
    )
    assert exact.check_set_pass
    assert exact.accepted

    too_large = verify(
        presentation,
        0,
        0.9,
        0.01,
        baseline.minimum_block_check_count + 1,
    )
    assert not too_large.check_set_pass
    assert not too_large.accepted


def test_recipient_evidence_hash_is_transcript_and_label_bound() -> None:
    profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 53)
    presentation = make_presentation(
        512,
        1.0,
        profile,
        np.random.default_rng(59),
        "honest",
        0,
        5,
    )
    assert presentation.evidence_hash(0) != presentation.evidence_hash(4)
    assert presentation.evidence_hash(0) != presentation.preparation_commitment()

    changed = replace(presentation, outcomes=np.bitwise_xor(presentation.outcomes, 1))
    assert changed.evidence_hash(0) != presentation.evidence_hash(0)

    changed_routing_mask = replace(
        presentation,
        routing_mask=np.bitwise_xor(presentation.routing_mask, 1),
    )
    assert changed_routing_mask.evidence_hash(0) != presentation.evidence_hash(0)

    changed_routing_vector = replace(
        presentation,
        routing_vector=presentation.routing_vector ^ 1,
    )
    assert changed_routing_vector.evidence_hash(0) != presentation.evidence_hash(0)


def test_recipient_choice_occurs_after_one_immutable_preparation() -> None:
    profile = calibrate_profile("ideal-stage-test", 4096, 0.0, 0.0, 61)
    prepared = prepare_presentation(
        1024,
        1.0,
        profile,
        np.random.default_rng(67),
        "honest",
        7,
    )
    routed = [prepared.route(label) for label in range(7)]

    assert all(
        item.preparation_commitment() == prepared.preparation_commitment()
        for item in routed
    )
    assert all(np.array_equal(item.outcomes, routed[0].outcomes) for item in routed)
    assert all(np.array_equal(item.routing_mask, routed[0].routing_mask) for item in routed)
    assert len({item.routing_vector for item in routed}) == 7
    assert prepared.route_width == 3


def test_maximum_256_recipient_label_routes_in_one_byte() -> None:
    profile = calibrate_profile("ideal-byte-test", 2048, 0.0, 0.0, 69)
    prepared = prepare_presentation(
        128,
        1.0,
        profile,
        np.random.default_rng(71),
        "honest",
        256,
    )
    presentation = prepared.route(255)
    assert presentation.route_width == 8
    assert 0 <= presentation.routing_vector <= 255
    assert presentation.total_quantum_states == 8 * 128


def test_minimum_check_count_derivation_meets_shortfall_bound() -> None:
    assert derive_minimum_check_count(128, 0.75, 0.001) == 33
    assert derive_minimum_check_count(512, 0.75, 0.001) == 162


def test_adjacent_strategy_targets_one_differing_binary_block() -> None:
    profile = calibrate_profile("ideal-adjacent-test", 4096, 0.0, 0.0, 73)
    prepared = prepare_presentation(
        256,
        0.9,
        profile,
        np.random.default_rng(79),
        "adjacent",
        5,
        (0, 1),
    )
    assert prepared.route_width == 3
    assert prepared.total_quantum_states == 768
    assert prepared.route(0).recipient_count == 5

    with pytest.raises(ValueError, match="Hamming distance one"):
        prepare_presentation(
            256,
            0.9,
            profile,
            np.random.default_rng(83),
            "adjacent",
            5,
            (0, 3),
        )
