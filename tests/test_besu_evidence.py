from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path

from qcurrency_experiments.besu_evidence import validate_and_summarize


EXPECTED_GAS_LIMITS = {
    "deployment": "8000000",
    "grantRole": "200000",
    "onboardRecipients": "2000000",
    "depositReserve": "200000",
    "createPreparingToken": "1000000",
    "activateToken": "200000",
    "redeemWithCertificate": "500000",
}
EXPECTED_NONCE_MANAGEMENT = "ethers NonceManager per submitting signer"


def _write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2), encoding="utf-8")


def _write_csv(path: Path, rows: list[dict[str, object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def _describe(count: int, value: float) -> dict[str, float | int]:
    return {
        "count": count,
        "mean": value,
        "standardDeviation": 0.0,
        "median": value,
        "p25": value,
        "p75": value,
        "p95": value,
        "minimum": value,
        "maximum": value,
    }


def _build_fixture(root: Path) -> None:
    output = root / "outputs" / "processed"
    source = root / "source.txt"
    source.write_text("evidence source", encoding="utf-8")
    evidence_paths: list[Path] = []
    for validators in (4, 7):
        suffix = f"validators{validators}"
        smoke_path = output / f"besu_smoke_{suffix}.json"
        _write_json(
            smoke_path,
            {
                "validatorCount": validators,
                "finalState": 4,
                "blockPeriodSeconds": 1,
                "requestTimeoutSeconds": 2,
                "explicitGasLimits": EXPECTED_GAS_LIMITS,
                "nonceManagement": EXPECTED_NONCE_MANAGEMENT,
                "reserveInvariant": {"holds": True},
            },
        )
        evidence_paths.append(smoke_path)

        latency_summary: dict[str, object] = {}
        raw_latency: list[dict[str, object]] = []
        for recipient_count in (2, 3, 5, 7):
            latency_summary[str(recipient_count)] = {
                "routeWidth": (recipient_count - 1).bit_length(),
                "operationalAssuranceMs": _describe(50, 10.0),
                "localVerificationMs": _describe(50, 5.0),
                "settlementConfirmationMs": _describe(50, 1000.0),
                "settlementTotalMs": _describe(50, 1001.0),
                "stageTwoTotalMs": _describe(50, 1011.0),
                "assuranceLeadMs": _describe(50, 1001.0),
            }
            raw_latency.extend(
                {
                    "recipientCount": recipient_count,
                    "assuranceLeadMs": 1001.0,
                }
                for _ in range(50)
            )
        latency_json = output / f"besu_latency_summary_{suffix}.json"
        latency_csv = output / f"besu_latency_raw_{suffix}.csv"
        _write_json(
            latency_json,
            {
                "validatorCount": validators,
                "repetitions": 50,
                "warmups": 5,
                "recipientCounts": [2, 3, 5, 7],
                "explicitGasLimits": EXPECTED_GAS_LIMITS,
                "nonceManagement": EXPECTED_NONCE_MANAGEMENT,
                "reserveInvariantHolds": True,
                "summary": latency_summary,
            },
        )
        _write_csv(latency_csv, raw_latency)
        evidence_paths.extend((latency_json, latency_csv))

        throughput_summary: dict[str, object] = {}
        batch_rows: list[dict[str, object]] = []
        transaction_rows: list[dict[str, object]] = []
        for batch_size in (1, 10, 25, 50, 100):
            throughput_summary[str(batch_size)] = {
                "throughputTransactionsPerSecond": _describe(10, float(batch_size)),
                "batchWallTimeMs": _describe(10, 1000.0),
                "transactionsPerSettlementBlock": _describe(10, float(batch_size)),
                "transactionConfirmationMs": _describe(batch_size * 10, 1000.0),
                "transactionGasUsed": _describe(batch_size * 10, 100000.0),
            }
            batch_rows.extend({"batchSize": batch_size} for _ in range(10))
            transaction_rows.extend({"batchSize": batch_size} for _ in range(batch_size * 10))
        throughput_json = output / f"besu_throughput_summary_{suffix}.json"
        throughput_batches = output / f"besu_throughput_batches_{suffix}.csv"
        throughput_transactions = output / f"besu_throughput_transactions_{suffix}.csv"
        _write_json(
            throughput_json,
            {
                "validatorCount": validators,
                "batchSizes": [1, 10, 25, 50, 100],
                "repetitions": 10,
                "warmups": 2,
                "explicitGasLimits": EXPECTED_GAS_LIMITS,
                "nonceManagement": EXPECTED_NONCE_MANAGEMENT,
                "totalMeasuredTransactions": 1860,
                "reserveInvariantHolds": True,
                "summary": throughput_summary,
            },
        )
        _write_csv(throughput_batches, batch_rows)
        _write_csv(throughput_transactions, transaction_rows)
        evidence_paths.extend((throughput_json, throughput_batches, throughput_transactions))

        faults = (validators - 1) // 3
        fault_path = output / f"besu_fault_{suffix}.json"
        _write_json(
            fault_path,
            {
                "validatorCount": validators,
                "toleratedFaultCount": faults,
                "explicitGasLimits": EXPECTED_GAS_LIMITS,
                "nonceManagement": EXPECTED_NONCE_MANAGEMENT,
                "withinFaultThreshold": {
                    "observationLimitMs": 180000,
                    "committed": True,
                    "confirmationMs": 1000.0,
                },
                "belowQuorum": {
                    "blockProductionPaused": True,
                    "committedDuringObservation": False,
                    "settlementObservationMs": 8000.0,
                    "blockHeightAtEnd": 40,
                },
                "recoveredQuorum": {
                    "blockProductionResumed": True,
                    "firstCommittedBlockAfterRestart": 41,
                    "blockProductionRecoveryMs": 1500.0,
                    "transactionRebroadcast": False,
                    "pendingSettlementCommitted": True,
                    "confirmationMsAfterRestart": 2000.0,
                },
                "reserveInvariantHolds": True,
            },
        )
        evidence_paths.append(fault_path)

    entries = [
        {
            "name": path.name,
            "bytes": path.stat().st_size,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest().upper(),
        }
        for path in evidence_paths
    ]
    _write_json(
        output / "besu_experiment_manifest.json",
        {
            "generatedAt": "2026-08-17T00:00:00Z",
            "validatorCounts": [4, 7],
            "latencyRepetitions": 50,
            "latencyWarmups": 5,
            "throughputRepetitions": 10,
            "throughputWarmups": 2,
            "readinessTimeoutMs": 600000,
            "sourceFiles": [
                {
                    "path": "source.txt",
                    "bytes": source.stat().st_size,
                    "sha256": hashlib.sha256(source.read_bytes()).hexdigest().upper(),
                }
            ],
            "evidenceFiles": entries,
        },
    )


def test_validates_complete_matrix(tmp_path: Path) -> None:
    _build_fixture(tmp_path)
    result = validate_and_summarize(tmp_path)
    assert result["status"] == "validated"
    assert len(result["latency"]) == 8
    assert len(result["throughput"]) == 10
    assert [row["toleratedFaultCount"] for row in result["faultTolerance"]] == [1, 2]


def test_rejects_changed_evidence(tmp_path: Path) -> None:
    _build_fixture(tmp_path)
    path = tmp_path / "outputs" / "processed" / "besu_fault_validators4.json"
    path.write_text(path.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    try:
        validate_and_summarize(tmp_path)
    except ValueError as error:
        assert "mismatch" in str(error).lower()
    else:
        raise AssertionError("Changed evidence was accepted")
