from __future__ import annotations

from qcurrency_experiments.ibm_hardware import analyze_counts


def test_hardware_count_analysis() -> None:
    config = {
        "ibm": {
            "circuits": [
                {"prep_basis": 0, "prep_bit": 0, "measurement": "z"},
                {"prep_basis": 0, "prep_bit": 1, "measurement": "z"},
                {"prep_basis": 1, "prep_bit": 0, "measurement": "x"},
                {"prep_basis": 1, "prep_bit": 1, "measurement": "x"},
                {"prep_basis": 0, "prep_bit": 0, "measurement": "breidbart"},
                {"prep_basis": 1, "prep_bit": 0, "measurement": "breidbart"},
            ]
        }
    }
    counts = [
        {"0": 1024},
        {"1": 1014, "0": 10},
        {"0": 1024},
        {"1": 1018, "0": 6},
        {"0": 844, "1": 180},
        {"0": 880, "1": 144},
    ]

    analysis = analyze_counts(counts, config)

    assert analysis["matched_basis"]["correct_count"] == 4080
    assert analysis["matched_basis"]["error_count"] == 16
    assert analysis["breidbart"]["correct_count"] == 1724
    assert analysis["breidbart"]["error_count"] == 324
