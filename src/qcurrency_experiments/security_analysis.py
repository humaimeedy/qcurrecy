from __future__ import annotations

from pathlib import Path
import json
from math import exp, log, log10

import yaml

from .aer_calibration import load_profiles
from .qt1 import derive_minimum_check_count, route_width_for_recipient_count
from .plots import plot_targeted_adjacent_security
from .simulation import simulate_targeted_adjacent_pair_condition, write_csv
from .statistics import (
    binary_dual_accept_probability,
    single_block_accept_probability,
)


ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "configs" / "experiment.yaml"
OUTPUT_ROOT = ROOT / "outputs"


def mean_mismatch_probability(profile, measurement_basis: int | None) -> float:
    probabilities = []
    for preparation_basis in (0, 1):
        for preparation_bit in (0, 1):
            basis = preparation_basis if measurement_basis is None else measurement_basis
            probabilities.append(
                1.0 - profile.p_correct(preparation_basis, preparation_bit, basis)
            )
    return sum(probabilities) / len(probabilities)


def main() -> None:
    config = yaml.safe_load(CONFIG_PATH.read_text(encoding="utf-8"))
    analysis = config["security_analysis"]
    protocol = config["protocol"]
    profiles = load_profiles(OUTPUT_ROOT / "raw" / "aer_calibration.json")
    profile = profiles["moderate"]
    breidbart_mismatch = mean_mismatch_probability(profile, 2)
    honest_mismatch = mean_mismatch_probability(profile, None)
    analytic_records: list[dict] = []

    for token_size in analysis["analytic_token_sizes"]:
        minimum_check_count = derive_minimum_check_count(
            token_size,
            protocol["gamma_detection"],
            protocol["maximum_check_shortfall_probability"],
        )
        binary_probability, binary_log10 = binary_dual_accept_probability(
            token_size=token_size,
            detection_probability=protocol["detection_probability"],
            gamma_detection=protocol["gamma_detection"],
            gamma_error=protocol["gamma_error"],
            minimum_check_count=minimum_check_count,
            mismatch_probability=breidbart_mismatch,
        )
        honest_probability, honest_log10 = single_block_accept_probability(
            token_size=token_size,
            detection_probability=protocol["detection_probability"],
            gamma_detection=protocol["gamma_detection"],
            gamma_error=protocol["gamma_error"],
            minimum_check_count=minimum_check_count,
            mismatch_probability=honest_mismatch,
        )
        for recipient_count in protocol["recipient_counts"]:
            route_width = route_width_for_recipient_count(recipient_count)
            log10_probability = binary_log10 + (route_width - 1) * honest_log10
            probability = (
                exp(log10_probability * log(10.0))
                if log10_probability > -308
                else 0.0
            )
            analytic_records.append(
                {
                    "profile": profile.name,
                    "attack": "targeted_adjacent",
                    "recipient_count": recipient_count,
                    "route_width": route_width,
                    "token_size": token_size,
                    "total_quantum_states": route_width * token_size,
                    "minimum_check_count": minimum_check_count,
                    "breidbart_mismatch_probability": breidbart_mismatch,
                    "honest_mismatch_probability": honest_mismatch,
                    "binary_dual_accept_probability": binary_probability,
                    "binary_dual_accept_log10": binary_log10,
                    "common_block_accept_probability": honest_probability,
                    "common_block_accept_log10": honest_log10,
                    "adjacent_conflict_probability": probability,
                    "adjacent_conflict_log10": log10_probability,
                }
            )

    empirical_records: list[dict] = []
    condition = 0
    for recipient_count in protocol["recipient_counts"]:
        for token_size in analysis["empirical_token_sizes"]:
            minimum_check_count = derive_minimum_check_count(
                token_size,
                protocol["gamma_detection"],
                protocol["maximum_check_shortfall_probability"],
            )
            record = simulate_targeted_adjacent_pair_condition(
                token_size=token_size,
                recipient_count=recipient_count,
                trials=analysis["targeted_pair_trials"],
                detection_probability=protocol["detection_probability"],
                gamma_detection=protocol["gamma_detection"],
                gamma_error=protocol["gamma_error"],
                minimum_check_count=minimum_check_count,
                profile=profile,
                seed=config["seed"] + 7_000 + condition,
            )
            matching = next(
                row
                for row in analytic_records
                if row["recipient_count"] == recipient_count
                and row["token_size"] == token_size
            )
            record["analytic_conflict_probability"] = matching[
                "adjacent_conflict_probability"
            ]
            record["analytic_conflict_log10"] = matching[
                "adjacent_conflict_log10"
            ]
            empirical_records.append(record)
            condition += 1

    risk_crossings = []
    for recipient_count in protocol["recipient_counts"]:
        rows = [
            row
            for row in analytic_records
            if row["recipient_count"] == recipient_count
        ]
        for tolerance in analysis["illustrative_risk_tolerances"]:
            qualifying = [
                row
                for row in rows
                if row["adjacent_conflict_log10"] <= log10(tolerance)
            ]
            risk_crossings.append(
                {
                    "recipient_count": recipient_count,
                    "route_width": route_width_for_recipient_count(recipient_count),
                    "illustrative_risk_tolerance": tolerance,
                    "smallest_evaluated_token_size": (
                        qualifying[0]["token_size"] if qualifying else None
                    ),
                }
            )

    processed = OUTPUT_ROOT / "processed"
    write_csv(analytic_records, processed / "analytic_adjacent_conflict.csv")
    write_csv(empirical_records, processed / "targeted_adjacent_attack.csv")
    plot_targeted_adjacent_security(
        analytic_records,
        empirical_records,
        OUTPUT_ROOT / "figures" / "targeted_adjacent_security",
    )
    (processed / "security_analysis_summary.json").write_text(
        json.dumps(
            {
                "profile": profile.name,
                "targetedPair": [0, 1],
                "targetedPairHammingDistance": 1,
                "targetedPairTrials": analysis["targeted_pair_trials"],
                "breidbartMismatchProbability": breidbart_mismatch,
                "honestMismatchProbability": honest_mismatch,
                "riskCrossings": risk_crossings,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print((processed / "security_analysis_summary.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
