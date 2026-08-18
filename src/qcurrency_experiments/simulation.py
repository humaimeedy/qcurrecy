from __future__ import annotations

from itertools import combinations
from pathlib import Path
import csv

import numpy as np

from .aer_calibration import CalibrationProfile
from .qt1 import make_presentation, route_width_for_recipient_count, verify
from .statistics import wilson_interval


def simulate_multi_recipient_condition(
    *,
    token_size: int,
    recipient_count: int,
    trials: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    mode: str,
    profile: CalibrationProfile,
    seed: int,
    intended_recipient: int = 0,
) -> tuple[dict[str, float | int | str], list[dict[str, float | int | str]]]:
    """Evaluate one immutable transcript at every eligible recipient label."""
    if not 0 <= intended_recipient < recipient_count:
        raise ValueError("intended_recipient must be eligible")

    rng = np.random.default_rng(seed)
    recipient_pairs = list(combinations(range(recipient_count), 2))
    pair_accepts = {pair: 0 for pair in recipient_pairs}
    recipient_accepts = np.zeros(recipient_count, dtype=np.int64)
    intended_accepts = 0
    any_other_accepts = 0
    conflicting_trials = 0
    aborts = 0
    undersized_checks = 0
    intended_error_rates: list[float] = []
    intended_check_counts: list[int] = []
    intended_minimum_block_check_counts: list[int] = []

    for _ in range(trials):
        presentation = make_presentation(
            token_size,
            detection_probability,
            profile,
            rng,
            mode,
            intended_recipient,
            recipient_count,
        )
        results = [
            verify(
                presentation,
                recipient,
                gamma_detection,
                gamma_error,
                minimum_check_count,
            )
            for recipient in range(recipient_count)
        ]
        accepted = np.asarray([result.accepted for result in results], dtype=bool)
        recipient_accepts += accepted.astype(np.int64)
        intended = results[intended_recipient]
        intended_accepts += int(intended.accepted)
        any_other_accepts += int(
            np.any(np.delete(accepted, intended_recipient))
        )
        conflicting_trials += int(np.count_nonzero(accepted) >= 2)
        for pair in recipient_pairs:
            pair_accepts[pair] += int(accepted[pair[0]] and accepted[pair[1]])
        aborts += int(not intended.detection_pass)
        undersized_checks += int(not intended.check_set_pass)
        intended_error_rates.append(intended.error_rate)
        intended_check_counts.append(intended.check_count)
        intended_minimum_block_check_counts.append(
            intended.minimum_block_check_count
        )

    intended_ci = wilson_interval(intended_accepts, trials)
    conflict_ci = wilson_interval(conflicting_trials, trials)
    pair_rates = [count / trials for count in pair_accepts.values()]
    route_width = route_width_for_recipient_count(recipient_count)
    wrong_decisions = trials * (recipient_count - 1)
    wrong_accepts = int(np.sum(recipient_accepts) - intended_accepts)

    summary: dict[str, float | int | str] = {
        "profile": profile.name,
        "mode": mode,
        "recipient_count": recipient_count,
        "route_width": route_width,
        "token_size": token_size,
        "total_quantum_states": route_width * token_size,
        "recipient_pair_count": len(recipient_pairs),
        "trials": trials,
        "detection_probability": detection_probability,
        "gamma_detection": gamma_detection,
        "gamma_error": gamma_error,
        "minimum_check_count": minimum_check_count,
        "intended_accepts": intended_accepts,
        "intended_accept_rate": intended_accepts / trials,
        "intended_ci_low": intended_ci[0],
        "intended_ci_high": intended_ci[1],
        "other_accepts": wrong_accepts,
        "other_accept_rate": wrong_accepts / wrong_decisions,
        "any_other_accepts": any_other_accepts,
        "any_other_accept_rate": any_other_accepts / trials,
        "dual_accepts": conflicting_trials,
        "dual_accept_rate": conflicting_trials / trials,
        "dual_ci_low": conflict_ci[0],
        "dual_ci_high": conflict_ci[1],
        "max_pair_dual_accept_rate": max(pair_rates, default=0.0),
        "mean_pair_dual_accept_rate": float(np.mean(pair_rates)) if pair_rates else 0.0,
        "abort_rate": aborts / trials,
        "undersized_check_rate": undersized_checks / trials,
        "mean_intended_error_rate": float(np.mean(intended_error_rates)),
        "mean_intended_check_count": float(np.mean(intended_check_counts)),
        "mean_intended_minimum_block_check_count": float(
            np.mean(intended_minimum_block_check_counts)
        ),
        "seed": seed,
    }

    pair_records: list[dict[str, float | int | str]] = []
    for first, second in recipient_pairs:
        count = pair_accepts[(first, second)]
        interval = wilson_interval(count, trials)
        pair_records.append(
            {
                "profile": profile.name,
                "mode": mode,
                "recipient_count": recipient_count,
                "route_width": route_width,
                "token_size": token_size,
                "total_quantum_states": route_width * token_size,
                "recipient_a": first,
                "recipient_b": second,
                "hamming_distance": (first ^ second).bit_count(),
                "trials": trials,
                "dual_accepts": count,
                "dual_accept_rate": count / trials,
                "dual_ci_low": interval[0],
                "dual_ci_high": interval[1],
                "seed": seed,
            }
        )
    return summary, pair_records


def simulate_condition(**kwargs) -> dict[str, float | int | str]:
    """Backward-compatible summary for the two-recipient and sensitivity sweeps."""
    recipient_count = int(kwargs.pop("recipient_count", 2))
    summary, _ = simulate_multi_recipient_condition(
        recipient_count=recipient_count,
        **kwargs,
    )
    return summary


def simulate_targeted_adjacent_pair_condition(
    *,
    token_size: int,
    recipient_count: int,
    trials: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    profile: CalibrationProfile,
    seed: int,
    targeted_pair: tuple[int, int] = (0, 1),
) -> dict[str, float | int | str]:
    """Evaluate a pair-aware attack against labels at Hamming distance one."""
    first, second = targeted_pair
    if (first ^ second).bit_count() != 1:
        raise ValueError("targeted_pair must have Hamming distance one")
    rng = np.random.default_rng(seed)
    first_accepts = 0
    second_accepts = 0
    conflicts = 0
    for _ in range(trials):
        presentation = make_presentation(
            token_size,
            detection_probability,
            profile,
            rng,
            "adjacent",
            first,
            recipient_count,
            targeted_pair,
        )
        first_result = verify(
            presentation,
            first,
            gamma_detection,
            gamma_error,
            minimum_check_count,
        )
        second_result = verify(
            presentation,
            second,
            gamma_detection,
            gamma_error,
            minimum_check_count,
        )
        first_accepts += int(first_result.accepted)
        second_accepts += int(second_result.accepted)
        conflicts += int(first_result.accepted and second_result.accepted)
    interval = wilson_interval(conflicts, trials)
    return {
        "profile": profile.name,
        "mode": "targeted_adjacent",
        "recipient_count": recipient_count,
        "route_width": route_width_for_recipient_count(recipient_count),
        "token_size": token_size,
        "total_quantum_states": route_width_for_recipient_count(recipient_count)
        * token_size,
        "target_recipient_a": first,
        "target_recipient_b": second,
        "hamming_distance": 1,
        "trials": trials,
        "detection_probability": detection_probability,
        "gamma_detection": gamma_detection,
        "gamma_error": gamma_error,
        "minimum_check_count": minimum_check_count,
        "first_accepts": first_accepts,
        "second_accepts": second_accepts,
        "dual_accepts": conflicts,
        "dual_accept_rate": conflicts / trials,
        "dual_ci_low": interval[0],
        "dual_ci_high": interval[1],
        "seed": seed,
    }


def write_csv(records: list[dict], path: Path) -> None:
    if not records:
        raise ValueError("records must not be empty")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(records[0].keys()))
        writer.writeheader()
        writer.writerows(records)
