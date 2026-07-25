from __future__ import annotations

from dataclasses import asdict
from pathlib import Path
import csv

import numpy as np

from .aer_calibration import CalibrationProfile
from .qt1 import make_presentation, verify
from .statistics import wilson_interval


def simulate_condition(
    *,
    token_size: int,
    trials: int,
    detection_probability: float,
    gamma_detection: float,
    gamma_error: float,
    minimum_check_count: int,
    mode: str,
    profile: CalibrationProfile,
    seed: int,
    intended_recipient: int = 0,
) -> dict[str, float | int | str]:
    rng = np.random.default_rng(seed)
    intended_accepts = 0
    other_accepts = 0
    dual_accepts = 0
    aborts = 0
    undersized_checks = 0
    intended_error_rates: list[float] = []
    intended_check_counts: list[int] = []
    for _ in range(trials):
        presentation = make_presentation(
            token_size, detection_probability, profile, rng, mode, intended_recipient
        )
        first = verify(
            presentation,
            intended_recipient,
            gamma_detection,
            gamma_error,
            minimum_check_count,
        )
        second = verify(
            presentation,
            1 - intended_recipient,
            gamma_detection,
            gamma_error,
            minimum_check_count,
        )
        intended_accepts += int(first.accepted)
        other_accepts += int(second.accepted)
        dual_accepts += int(first.accepted and second.accepted)
        aborts += int(not first.detection_pass)
        undersized_checks += int(not first.check_set_pass)
        intended_error_rates.append(first.error_rate)
        intended_check_counts.append(first.check_count)

    intended_ci = wilson_interval(intended_accepts, trials)
    dual_ci = wilson_interval(dual_accepts, trials)
    return {
        "profile": profile.name,
        "mode": mode,
        "token_size": token_size,
        "trials": trials,
        "detection_probability": detection_probability,
        "gamma_detection": gamma_detection,
        "gamma_error": gamma_error,
        "minimum_check_count": minimum_check_count,
        "intended_accepts": intended_accepts,
        "intended_accept_rate": intended_accepts / trials,
        "intended_ci_low": intended_ci[0],
        "intended_ci_high": intended_ci[1],
        "other_accepts": other_accepts,
        "other_accept_rate": other_accepts / trials,
        "dual_accepts": dual_accepts,
        "dual_accept_rate": dual_accepts / trials,
        "dual_ci_low": dual_ci[0],
        "dual_ci_high": dual_ci[1],
        "abort_rate": aborts / trials,
        "undersized_check_rate": undersized_checks / trials,
        "mean_intended_error_rate": float(np.mean(intended_error_rates)),
        "mean_intended_check_count": float(np.mean(intended_check_counts)),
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
