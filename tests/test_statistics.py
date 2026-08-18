from math import comb

import pytest

from qcurrency_experiments.statistics import (
    binary_dual_accept_probability,
    single_block_accept_probability,
)


def _binomial_probability(trials: int, successes: int, probability: float) -> float:
    return (
        comb(trials, successes)
        * probability**successes
        * (1.0 - probability) ** (trials - successes)
    )


def _brute_binary_dual_probability(
    *,
    token_size: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    mismatch_probability: float,
) -> float:
    total = 0.0
    for detected in range(token_size + 1):
        if detected < gamma_detection * token_size:
            continue
        detected_probability = _binomial_probability(
            token_size,
            detected,
            detection_probability,
        )
        for first_checks in range(detected + 1):
            second_checks = detected - first_checks
            if first_checks < minimum_check_count or second_checks < minimum_check_count:
                continue
            split_probability = _binomial_probability(detected, first_checks, 0.5)
            first_pass = sum(
                _binomial_probability(first_checks, errors, mismatch_probability)
                for errors in range(int(gamma_error * first_checks) + 1)
            )
            second_pass = sum(
                _binomial_probability(second_checks, errors, mismatch_probability)
                for errors in range(int(gamma_error * second_checks) + 1)
            )
            total += detected_probability * split_probability * first_pass * second_pass
    return total


def test_analytic_dual_accept_probability_decreases_with_token_size() -> None:
    small, small_log10 = binary_dual_accept_probability(
        token_size=128,
        detection_probability=0.9,
        gamma_detection=0.75,
        gamma_error=0.08,
        minimum_check_count=33,
        mismatch_probability=0.1594375,
    )
    large, large_log10 = binary_dual_accept_probability(
        token_size=512,
        detection_probability=0.9,
        gamma_detection=0.75,
        gamma_error=0.08,
        minimum_check_count=162,
        mismatch_probability=0.1594375,
    )
    assert 0.0 < large < small < 1.0
    assert large_log10 < small_log10 < 0.0


def test_honest_single_block_probability_is_bounded() -> None:
    probability, log10_probability = single_block_accept_probability(
        token_size=128,
        detection_probability=0.9,
        gamma_detection=0.75,
        gamma_error=0.08,
        minimum_check_count=33,
        mismatch_probability=0.0174375,
    )
    assert 0.0 < probability <= 1.0
    assert log10_probability <= 0.0


def test_binary_dual_probability_matches_independent_small_case_enumeration() -> None:
    parameters = {
        "token_size": 8,
        "detection_probability": 0.8,
        "gamma_detection": 0.5,
        "gamma_error": 0.25,
        "minimum_check_count": 1,
        "mismatch_probability": 0.2,
    }
    probability, _ = binary_dual_accept_probability(**parameters)
    expected = _brute_binary_dual_probability(**parameters)
    assert probability == pytest.approx(expected, rel=1e-12, abs=1e-15)


@pytest.mark.parametrize(
    "field,value",
    [
        ("token_size", 0),
        ("detection_probability", 1.1),
        ("gamma_detection", -0.1),
        ("gamma_error", 1.1),
        ("minimum_check_count", 0),
        ("mismatch_probability", -0.1),
    ],
)
def test_probability_functions_reject_invalid_parameters(field: str, value: float) -> None:
    parameters = {
        "token_size": 8,
        "detection_probability": 0.8,
        "gamma_detection": 0.5,
        "gamma_error": 0.25,
        "minimum_check_count": 1,
        "mismatch_probability": 0.2,
    }
    parameters[field] = value
    with pytest.raises(ValueError):
        binary_dual_accept_probability(**parameters)
