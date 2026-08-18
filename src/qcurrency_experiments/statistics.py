from __future__ import annotations

from math import ceil, exp, log, sqrt

import numpy as np
from scipy.special import logsumexp
from scipy.stats import binom


def wilson_interval(successes: int, trials: int, z: float = 1.959963984540054) -> tuple[float, float]:
    """Return a two-sided Wilson score interval for a binomial proportion."""
    if trials <= 0:
        return (0.0, 1.0)
    p = successes / trials
    z2 = z * z
    denominator = 1.0 + z2 / trials
    centre = (p + z2 / (2.0 * trials)) / denominator
    margin = z * sqrt((p * (1.0 - p) + z2 / (4.0 * trials)) / trials) / denominator
    return (max(0.0, centre - margin), min(1.0, centre + margin))


def percentile(values: list[float], q: float) -> float:
    if not values:
        raise ValueError("values must not be empty")
    ordered = sorted(values)
    position = (len(ordered) - 1) * q
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    weight = position - lower
    return ordered[lower] * (1.0 - weight) + ordered[upper] * weight


def _probability_and_log10(log_probability: float) -> tuple[float, float]:
    if not np.isfinite(log_probability):
        return 0.0, float("-inf")
    return (
        exp(log_probability) if log_probability > log(np.finfo(float).tiny) else 0.0,
        log_probability / log(10.0),
    )


def binary_dual_accept_probability(
    *,
    token_size: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    mismatch_probability: float,
) -> tuple[float, float]:
    """Exact finite-size probability for a symmetric binary dual presentation.

    Each detected position is checked by exactly one of two complementary
    recipient labels.  The sum is evaluated in log space and includes the
    detection, minimum-check-set, and error-rate acceptance rules.
    """
    _validate_probability_parameters(
        token_size=token_size,
        detection_probability=detection_probability,
        gamma_detection=gamma_detection,
        gamma_error=gamma_error,
        minimum_check_count=minimum_check_count,
        mismatch_probability=mismatch_probability,
    )
    minimum_detections = ceil(gamma_detection * token_size)
    lower_detection = max(minimum_detections, 2 * minimum_check_count)
    detection_terms: list[float] = []
    for detected in range(lower_detection, token_size + 1):
        first_checks = np.arange(
            minimum_check_count,
            detected - minimum_check_count + 1,
        )
        if first_checks.size == 0:
            continue
        second_checks = detected - first_checks
        first_error_limit = np.floor(gamma_error * first_checks).astype(int)
        second_error_limit = np.floor(gamma_error * second_checks).astype(int)
        conditional_terms = (
            binom.logpmf(first_checks, detected, 0.5)
            + binom.logcdf(first_error_limit, first_checks, mismatch_probability)
            + binom.logcdf(second_error_limit, second_checks, mismatch_probability)
        )
        detection_terms.append(
            float(binom.logpmf(detected, token_size, detection_probability))
            + float(logsumexp(conditional_terms))
        )
    return _probability_and_log10(float(logsumexp(detection_terms)))


def single_block_accept_probability(
    *,
    token_size: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    mismatch_probability: float,
) -> tuple[float, float]:
    """Exact finite-size acceptance probability for one routed QT1 block."""
    _validate_probability_parameters(
        token_size=token_size,
        detection_probability=detection_probability,
        gamma_detection=gamma_detection,
        gamma_error=gamma_error,
        minimum_check_count=minimum_check_count,
        mismatch_probability=mismatch_probability,
    )
    minimum_detections = ceil(gamma_detection * token_size)
    lower_detection = max(minimum_detections, minimum_check_count)
    detection_terms: list[float] = []
    for detected in range(lower_detection, token_size + 1):
        checks = np.arange(minimum_check_count, detected + 1)
        error_limits = np.floor(gamma_error * checks).astype(int)
        conditional_terms = binom.logpmf(checks, detected, 0.5) + binom.logcdf(
            error_limits,
            checks,
            mismatch_probability,
        )
        detection_terms.append(
            float(binom.logpmf(detected, token_size, detection_probability))
            + float(logsumexp(conditional_terms))
        )
    return _probability_and_log10(float(logsumexp(detection_terms)))


def _validate_probability_parameters(
    *,
    token_size: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    mismatch_probability: float,
) -> None:
    if token_size <= 0:
        raise ValueError("token_size must be positive")
    if not 0.0 <= detection_probability <= 1.0:
        raise ValueError("detection_probability must be in [0, 1]")
    if not 0.0 <= gamma_detection <= 1.0:
        raise ValueError("gamma_detection must be in [0, 1]")
    if not 0.0 <= gamma_error <= 1.0:
        raise ValueError("gamma_error must be in [0, 1]")
    if not 1 <= minimum_check_count <= token_size:
        raise ValueError("minimum_check_count must be in [1, token_size]")
    if not 0.0 <= mismatch_probability <= 1.0:
        raise ValueError("mismatch_probability must be in [0, 1]")
