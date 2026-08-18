from __future__ import annotations

from dataclasses import asdict, dataclass
import csv
import json
from math import ceil, log2
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "configs" / "experiment.yaml"
OUTPUT_ROOT = ROOT / "outputs" / "processed"
HOURS_PER_YEAR = 365 * 24


@dataclass(frozen=True)
class CapacityResult:
    transactions: int
    operating_window_hours: float
    transaction_rate_per_hour: float
    recipient_count: int
    route_width: int
    token_size: int
    states_per_token: int
    total_prepared_states: int
    operating_window_state_rate_per_second: float
    preparation_window_hours: float
    preparation_window_state_rate_per_second: float
    token_value_units: float
    reserve_coverage_factor: float
    lock_duration_hours: float
    average_concurrent_tokens: float
    average_locked_reserve_units: float
    annual_funding_rate: float
    opportunity_cost_per_token_units: float
    opportunity_cost_for_workload_units: float


def evaluate_capacity(
    *,
    transactions: int,
    operating_window_hours: float,
    preparation_window_hours: float,
    recipient_count: int,
    token_size: int,
    token_value_units: float,
    reserve_coverage_factor: float,
    annual_funding_rate: float,
    lock_duration_hours: float,
) -> CapacityResult:
    if transactions <= 0:
        raise ValueError("transactions must be positive")
    if operating_window_hours <= 0 or preparation_window_hours <= 0:
        raise ValueError("time windows must be positive")
    if recipient_count < 2 or token_size <= 0:
        raise ValueError("recipient_count must be at least two and token_size positive")
    if token_value_units <= 0 or reserve_coverage_factor <= 0:
        raise ValueError("token value and reserve coverage must be positive")
    if annual_funding_rate < 0 or lock_duration_hours < 0:
        raise ValueError("funding rate and lock duration cannot be negative")

    route_width = ceil(log2(recipient_count))
    states_per_token = route_width * token_size
    total_prepared_states = transactions * states_per_token
    transaction_rate_per_hour = transactions / operating_window_hours
    average_concurrent_tokens = transaction_rate_per_hour * lock_duration_hours
    average_locked_reserve_units = (
        average_concurrent_tokens * token_value_units * reserve_coverage_factor
    )
    opportunity_cost_per_token_units = (
        token_value_units
        * reserve_coverage_factor
        * annual_funding_rate
        * lock_duration_hours
        / HOURS_PER_YEAR
    )

    return CapacityResult(
        transactions=transactions,
        operating_window_hours=operating_window_hours,
        transaction_rate_per_hour=transaction_rate_per_hour,
        recipient_count=recipient_count,
        route_width=route_width,
        token_size=token_size,
        states_per_token=states_per_token,
        total_prepared_states=total_prepared_states,
        operating_window_state_rate_per_second=(
            total_prepared_states / (operating_window_hours * 3600)
        ),
        preparation_window_hours=preparation_window_hours,
        preparation_window_state_rate_per_second=(
            total_prepared_states / (preparation_window_hours * 3600)
        ),
        token_value_units=token_value_units,
        reserve_coverage_factor=reserve_coverage_factor,
        lock_duration_hours=lock_duration_hours,
        average_concurrent_tokens=average_concurrent_tokens,
        average_locked_reserve_units=average_locked_reserve_units,
        annual_funding_rate=annual_funding_rate,
        opportunity_cost_per_token_units=opportunity_cost_per_token_units,
        opportunity_cost_for_workload_units=(
            transactions * opportunity_cost_per_token_units
        ),
    )


def main() -> None:
    config = yaml.safe_load(CONFIG_PATH.read_text(encoding="utf-8"))["capacity_model"]
    base_arguments = {
        key: config[key]
        for key in (
            "transactions",
            "operating_window_hours",
            "preparation_window_hours",
            "recipient_count",
            "token_size",
            "token_value_units",
            "reserve_coverage_factor",
            "annual_funding_rate",
        )
    }
    records = [
        evaluate_capacity(**base_arguments, lock_duration_hours=duration)
        for duration in config["sensitivity_lock_duration_hours"]
    ]
    baseline = evaluate_capacity(
        **base_arguments,
        lock_duration_hours=config["lock_duration_hours"],
    )

    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
    csv_path = OUTPUT_ROOT / "reserve_capacity_sensitivity.csv"
    rows = [asdict(record) for record in records]
    with csv_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)

    summary = {
        "status": "illustrative sensitivity analysis",
        "interpretation": (
            "Inputs are declared workload assumptions rather than measured demand, "
            "market prices, or production deployment results."
        ),
        "baseline": asdict(baseline),
        "sensitivityFile": csv_path.name,
    }
    summary_path = OUTPUT_ROOT / "reserve_capacity_summary.json"
    summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(summary_path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
