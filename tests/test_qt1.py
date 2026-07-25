from __future__ import annotations

import numpy as np

from qcurrency_experiments.aer_calibration import calibrate_profile
from dataclasses import replace

from qcurrency_experiments.qt1 import (
    derive_minimum_check_count,
    make_presentation,
    prepare_presentation,
    verify,
)


def test_ideal_honest_presentation_passes_intended_recipient() -> None:
    profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 17)
    presentation = make_presentation(
        4096, 1.0, profile, np.random.default_rng(23), "honest", 0
    )
    intended = verify(presentation, 0, 0.9, 0.01, 1500)
    other = verify(presentation, 1, 0.9, 0.01, 1500)
    assert intended.accepted
    assert intended.error_count == 0
    assert not other.accepted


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


def test_detection_threshold_aborts() -> None:
    profile = calibrate_profile("ideal-test", 2048, 0.0, 0.0, 29)
    presentation = make_presentation(
        1024, 0.1, profile, np.random.default_rng(31), "honest", 0
    )
    result = verify(presentation, 0, 0.8, 0.1, 1)
    assert not result.detection_pass
    assert not result.accepted


def test_minimum_check_count_is_enforced_exactly() -> None:
    profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 43)
    presentation = make_presentation(
        1024, 1.0, profile, np.random.default_rng(47), "honest", 0
    )
    baseline = verify(presentation, 0, 0.9, 0.01, 1)
    exact = verify(presentation, 0, 0.9, 0.01, baseline.check_count)
    assert exact.check_set_pass
    assert exact.accepted

    too_large = verify(presentation, 0, 0.9, 0.01, baseline.check_count + 1)
    assert not too_large.check_set_pass
    assert not too_large.accepted


def test_recipient_evidence_hash_is_distinct_from_preparation_and_recipient_bound() -> None:
    profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 53)
    presentation = make_presentation(
        512, 1.0, profile, np.random.default_rng(59), "honest", 0
    )
    assert presentation.evidence_hash(0) != presentation.evidence_hash(1)
    assert presentation.evidence_hash(0) != presentation.preparation_commitment()

    changed = replace(presentation, outcomes=np.bitwise_xor(presentation.outcomes, 1))
    assert changed.evidence_hash(0) != presentation.evidence_hash(0)

    changed_routing_mask = replace(
        presentation,
        routing_mask=np.bitwise_xor(presentation.routing_mask, 1),
    )
    assert changed_routing_mask.evidence_hash(0) != presentation.evidence_hash(0)

    changed_routing_bit = replace(presentation, routing_bit=1 - presentation.routing_bit)
    assert changed_routing_bit.evidence_hash(0) != presentation.evidence_hash(0)


def test_recipient_choice_occurs_after_one_immutable_preparation() -> None:
    profile = calibrate_profile("ideal-stage-test", 4096, 0.0, 0.0, 61)
    prepared = prepare_presentation(
        1024,
        1.0,
        profile,
        np.random.default_rng(67),
        "honest",
    )
    to_recipient_zero = prepared.route(0)
    to_recipient_one = prepared.route(1)

    assert (
        to_recipient_zero.preparation_commitment()
        == to_recipient_one.preparation_commitment()
        == prepared.preparation_commitment()
    )
    assert np.array_equal(to_recipient_zero.outcomes, to_recipient_one.outcomes)
    assert np.array_equal(
        to_recipient_zero.routing_mask,
        to_recipient_one.routing_mask,
    )
    assert to_recipient_zero.routing_bit != to_recipient_one.routing_bit


def test_minimum_check_count_derivation_meets_shortfall_bound() -> None:
    assert derive_minimum_check_count(128, 0.75, 0.001) == 33
    assert derive_minimum_check_count(512, 0.75, 0.001) == 162
