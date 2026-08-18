from __future__ import annotations

import pytest

from qcurrency_experiments.capacity_model import evaluate_capacity


def test_capacity_model_matches_declared_example() -> None:
    result = evaluate_capacity(
        transactions=1000,
        operating_window_hours=8,
        preparation_window_hours=1,
        recipient_count=5,
        token_size=2048,
        token_value_units=100000,
        reserve_coverage_factor=1.0,
        annual_funding_rate=0.05,
        lock_duration_hours=2,
    )

    assert result.route_width == 3
    assert result.states_per_token == 6144
    assert result.total_prepared_states == 6_144_000
    assert result.operating_window_state_rate_per_second == pytest.approx(213.333333)
    assert result.preparation_window_state_rate_per_second == pytest.approx(1706.666667)
    assert result.average_concurrent_tokens == 250
    assert result.average_locked_reserve_units == 25_000_000
    assert result.opportunity_cost_per_token_units == pytest.approx(1.141552511)
    assert result.opportunity_cost_for_workload_units == pytest.approx(1141.552511)


@pytest.mark.parametrize(
    "keyword,value",
    [
        ("transactions", 0),
        ("operating_window_hours", 0),
        ("preparation_window_hours", 0),
        ("recipient_count", 1),
        ("token_size", 0),
        ("token_value_units", 0),
        ("reserve_coverage_factor", 0),
        ("annual_funding_rate", -0.01),
        ("lock_duration_hours", -1),
    ],
)
def test_capacity_model_rejects_invalid_inputs(keyword: str, value: float) -> None:
    arguments = {
        "transactions": 1000,
        "operating_window_hours": 8,
        "preparation_window_hours": 1,
        "recipient_count": 5,
        "token_size": 2048,
        "token_value_units": 100000,
        "reserve_coverage_factor": 1.0,
        "annual_funding_rate": 0.05,
        "lock_duration_hours": 2,
    }
    arguments[keyword] = value
    with pytest.raises(ValueError):
        evaluate_capacity(**arguments)
