"""Validation and aggregation for the reproducible Besu QBFT experiment."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path
from typing import Any


EXPECTED_VALIDATOR_COUNTS = (4, 7)
EXPECTED_RECIPIENT_COUNTS = (2, 3, 5, 7)
EXPECTED_BATCH_SIZES = (1, 10, 25, 50, 100)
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
EXPECTED_WITHIN_THRESHOLD_OBSERVATION_MS = 180_000


def _read_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8-sig") as handle:
        value = json.load(handle)
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {path}")
    return value


def _read_csv(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().upper()


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _metric(summary: dict[str, Any], name: str) -> dict[str, Any]:
    value = summary.get(name)
    _require(isinstance(value, dict), f"Missing metric summary: {name}")
    return value


def _validate_manifest(repository_root: Path, output_root: Path) -> dict[str, Any]:
    manifest_path = output_root / "besu_experiment_manifest.json"
    _require(manifest_path.is_file(), f"Missing experiment manifest: {manifest_path}")
    manifest = _read_json(manifest_path)
    _require(
        tuple(manifest.get("validatorCounts", [])) == EXPECTED_VALIDATOR_COUNTS,
        "The manifest must cover the four- and seven-validator topologies",
    )
    _require(manifest.get("latencyRepetitions") == 50, "Expected 50 latency repetitions")
    _require(manifest.get("latencyWarmups") == 5, "Expected five latency warmups")
    _require(
        manifest.get("throughputRepetitions") == 10,
        "Expected ten throughput repetitions",
    )
    _require(manifest.get("throughputWarmups") == 2, "Expected two throughput warmups")
    _require(
        manifest.get("readinessTimeoutMs") == 600_000,
        "Expected the declared 600000 ms startup-readiness allowance",
    )

    evidence_entries = manifest.get("evidenceFiles", [])
    _require(isinstance(evidence_entries, list), "Manifest evidenceFiles must be a list")
    expected_names: set[str] = set()
    for validator_count in EXPECTED_VALIDATOR_COUNTS:
        suffix = f"validators{validator_count}"
        expected_names.update(
            {
                f"besu_smoke_{suffix}.json",
                f"besu_latency_raw_{suffix}.csv",
                f"besu_latency_summary_{suffix}.json",
                f"besu_throughput_batches_{suffix}.csv",
                f"besu_throughput_transactions_{suffix}.csv",
                f"besu_throughput_summary_{suffix}.json",
                f"besu_fault_{suffix}.json",
            }
        )
    actual_names = {entry.get("name") for entry in evidence_entries}
    _require(actual_names == expected_names, "Manifest evidence-file set is incomplete or unexpected")
    for entry in evidence_entries:
        path = output_root / str(entry["name"])
        _require(path.is_file(), f"Missing evidence file: {path}")
        _require(path.stat().st_size == entry.get("bytes"), f"Size mismatch for {path.name}")
        _require(_sha256(path) == str(entry.get("sha256", "")).upper(), f"Hash mismatch for {path.name}")

    source_entries = manifest.get("sourceFiles", [])
    _require(isinstance(source_entries, list) and source_entries, "Manifest sourceFiles is empty")
    for entry in source_entries:
        path = repository_root / str(entry["path"])
        _require(path.is_file(), f"Missing source file: {path}")
        _require(path.stat().st_size == entry.get("bytes"), f"Source-size mismatch for {path}")
        _require(_sha256(path) == str(entry.get("sha256", "")).upper(), f"Source-hash mismatch for {path}")
    return manifest


def validate_and_summarize(repository_root: Path) -> dict[str, Any]:
    """Validate the complete evidence matrix and return manuscript-ready summaries."""

    repository_root = repository_root.resolve()
    output_root = repository_root / "outputs" / "processed"
    manifest = _validate_manifest(repository_root, output_root)
    latency_rows: list[dict[str, Any]] = []
    throughput_rows: list[dict[str, Any]] = []
    fault_rows: list[dict[str, Any]] = []

    for validator_count in EXPECTED_VALIDATOR_COUNTS:
        suffix = f"validators{validator_count}"
        smoke = _read_json(output_root / f"besu_smoke_{suffix}.json")
        _require(smoke.get("validatorCount") == validator_count, f"Smoke topology mismatch for {suffix}")
        _require(smoke.get("finalState") == 4, f"Smoke token did not redeem for {suffix}")
        _require(smoke.get("reserveInvariant", {}).get("holds") is True, f"Smoke reserve invariant failed for {suffix}")
        _require(smoke.get("blockPeriodSeconds") == 1, f"Unexpected block period for {suffix}")
        _require(smoke.get("requestTimeoutSeconds") == 2, f"Unexpected request timeout for {suffix}")
        _require(smoke.get("explicitGasLimits") == EXPECTED_GAS_LIMITS, f"Smoke gas-limit configuration mismatch for {suffix}")
        _require(smoke.get("nonceManagement") == EXPECTED_NONCE_MANAGEMENT, f"Smoke nonce policy mismatch for {suffix}")

        latency = _read_json(output_root / f"besu_latency_summary_{suffix}.json")
        latency_raw = _read_csv(output_root / f"besu_latency_raw_{suffix}.csv")
        _require(latency.get("validatorCount") == validator_count, f"Latency topology mismatch for {suffix}")
        _require(latency.get("repetitions") == 50 and latency.get("warmups") == 5, f"Latency repetition mismatch for {suffix}")
        _require(tuple(latency.get("recipientCounts", [])) == EXPECTED_RECIPIENT_COUNTS, f"Recipient grid mismatch for {suffix}")
        _require(latency.get("reserveInvariantHolds") is True, f"Latency reserve invariant failed for {suffix}")
        _require(latency.get("explicitGasLimits") == EXPECTED_GAS_LIMITS, f"Latency gas-limit configuration mismatch for {suffix}")
        _require(latency.get("nonceManagement") == EXPECTED_NONCE_MANAGEMENT, f"Latency nonce policy mismatch for {suffix}")
        _require(len(latency_raw) == 50 * len(EXPECTED_RECIPIENT_COUNTS), f"Latency row count mismatch for {suffix}")
        raw_leads = [float(row["assuranceLeadMs"]) for row in latency_raw]
        _require(all(value >= 0 for value in raw_leads), f"Operational assurance followed settlement in {suffix}")

        for recipient_count in EXPECTED_RECIPIENT_COUNTS:
            recipient_summary = latency.get("summary", {}).get(str(recipient_count))
            _require(isinstance(recipient_summary, dict), f"Missing J={recipient_count} latency summary for {suffix}")
            for metric_name in (
                "operationalAssuranceMs",
                "localVerificationMs",
                "settlementConfirmationMs",
                "settlementTotalMs",
                "stageTwoTotalMs",
                "assuranceLeadMs",
            ):
                metric = _metric(recipient_summary, metric_name)
                _require(metric.get("count") == 50, f"Metric count mismatch for {suffix}, J={recipient_count}, {metric_name}")
            _require(_metric(recipient_summary, "assuranceLeadMs")["minimum"] >= 0, f"Nonpositive sequencing margin for {suffix}, J={recipient_count}")
            latency_rows.append(
                {
                    "validatorCount": validator_count,
                    "recipientCount": recipient_count,
                    "routeWidth": recipient_summary["routeWidth"],
                    "operationalMedianMs": _metric(recipient_summary, "operationalAssuranceMs")["median"],
                    "operationalP95Ms": _metric(recipient_summary, "operationalAssuranceMs")["p95"],
                    "settlementMedianMs": _metric(recipient_summary, "settlementTotalMs")["median"],
                    "settlementP95Ms": _metric(recipient_summary, "settlementTotalMs")["p95"],
                    "leadMedianMs": _metric(recipient_summary, "assuranceLeadMs")["median"],
                    "leadP95Ms": _metric(recipient_summary, "assuranceLeadMs")["p95"],
                }
            )

        throughput = _read_json(output_root / f"besu_throughput_summary_{suffix}.json")
        batch_raw = _read_csv(output_root / f"besu_throughput_batches_{suffix}.csv")
        transaction_raw = _read_csv(output_root / f"besu_throughput_transactions_{suffix}.csv")
        expected_transactions = sum(EXPECTED_BATCH_SIZES) * 10
        _require(throughput.get("validatorCount") == validator_count, f"Throughput topology mismatch for {suffix}")
        _require(tuple(throughput.get("batchSizes", [])) == EXPECTED_BATCH_SIZES, f"Batch grid mismatch for {suffix}")
        _require(throughput.get("repetitions") == 10 and throughput.get("warmups") == 2, f"Throughput repetition mismatch for {suffix}")
        _require(
            throughput.get("explicitGasLimits") == EXPECTED_GAS_LIMITS,
            f"Throughput gas-limit configuration mismatch for {suffix}",
        )
        _require(throughput.get("nonceManagement") == EXPECTED_NONCE_MANAGEMENT, f"Throughput nonce policy mismatch for {suffix}")
        _require(throughput.get("totalMeasuredTransactions") == expected_transactions, f"Throughput transaction count mismatch for {suffix}")
        _require(throughput.get("reserveInvariantHolds") is True, f"Throughput reserve invariant failed for {suffix}")
        _require(len(batch_raw) == len(EXPECTED_BATCH_SIZES) * 10, f"Throughput batch-row mismatch for {suffix}")
        _require(len(transaction_raw) == expected_transactions, f"Throughput transaction-row mismatch for {suffix}")
        for batch_size in EXPECTED_BATCH_SIZES:
            batch_summary = throughput.get("summary", {}).get(str(batch_size))
            _require(isinstance(batch_summary, dict), f"Missing batch {batch_size} summary for {suffix}")
            tps = _metric(batch_summary, "throughputTransactionsPerSecond")
            _require(tps.get("count") == 10 and tps.get("minimum", 0) > 0, f"Invalid throughput summary for {suffix}, batch={batch_size}")
            throughput_rows.append(
                {
                    "validatorCount": validator_count,
                    "batchSize": batch_size,
                    "throughputMedianTps": tps["median"],
                    "throughputP95Tps": tps["p95"],
                    "batchMedianMs": _metric(batch_summary, "batchWallTimeMs")["median"],
                    "confirmationMedianMs": _metric(batch_summary, "transactionConfirmationMs")["median"],
                    "transactionsPerBlockMedian": _metric(batch_summary, "transactionsPerSettlementBlock")["median"],
                }
            )

        fault = _read_json(output_root / f"besu_fault_{suffix}.json")
        expected_faults = (validator_count - 1) // 3
        _require(fault.get("validatorCount") == validator_count, f"Fault topology mismatch for {suffix}")
        _require(fault.get("toleratedFaultCount") == expected_faults, f"Fault threshold mismatch for {suffix}")
        _require(fault.get("explicitGasLimits") == EXPECTED_GAS_LIMITS, f"Fault gas-limit configuration mismatch for {suffix}")
        _require(fault.get("nonceManagement") == EXPECTED_NONCE_MANAGEMENT, f"Fault nonce policy mismatch for {suffix}")
        _require(
            fault.get("withinFaultThreshold", {}).get("observationLimitMs")
            == EXPECTED_WITHIN_THRESHOLD_OBSERVATION_MS,
            f"Fault observation limit mismatch for {suffix}",
        )
        _require(fault.get("withinFaultThreshold", {}).get("committed") is True, f"Settlement failed within fault threshold for {suffix}")
        _require(fault.get("belowQuorum", {}).get("blockProductionPaused") is True, f"Block production continued below quorum for {suffix}")
        _require(fault.get("belowQuorum", {}).get("committedDuringObservation") is False, f"Settlement committed below quorum for {suffix}")
        _require(fault.get("recoveredQuorum", {}).get("blockProductionResumed") is True, f"Block production did not recover for {suffix}")
        _require(
            fault.get("recoveredQuorum", {}).get("firstCommittedBlockAfterRestart", 0)
            > fault.get("belowQuorum", {}).get("blockHeightAtEnd", 0),
            f"Recovered block height is inconsistent for {suffix}",
        )
        _require(
            fault.get("recoveredQuorum", {}).get("blockProductionRecoveryMs", 0) > 0,
            f"Block-production recovery time is missing for {suffix}",
        )
        _require(
            isinstance(fault.get("recoveredQuorum", {}).get("transactionRebroadcast"), bool),
            f"Transaction rebroadcast status is missing for {suffix}",
        )
        _require(fault.get("recoveredQuorum", {}).get("pendingSettlementCommitted") is True, f"Pending settlement did not recover for {suffix}")
        _require(fault.get("reserveInvariantHolds") is True, f"Fault-test reserve invariant failed for {suffix}")
        fault_rows.append(
            {
                "validatorCount": validator_count,
                "toleratedFaultCount": expected_faults,
                "withinThresholdObservationLimitMs": fault["withinFaultThreshold"]["observationLimitMs"],
                "withinThresholdConfirmationMs": fault["withinFaultThreshold"]["confirmationMs"],
                "belowQuorumObservationMs": fault["belowQuorum"]["settlementObservationMs"],
                "blockProductionRecoveryMs": fault["recoveredQuorum"]["blockProductionRecoveryMs"],
                "transactionRebroadcast": fault["recoveredQuorum"]["transactionRebroadcast"],
                "recoveryConfirmationMs": fault["recoveredQuorum"]["confirmationMsAfterRestart"],
                "reserveInvariantHolds": True,
            }
        )

    return {
        "status": "validated",
        "manifestGeneratedAt": manifest.get("generatedAt"),
        "validatorCounts": list(EXPECTED_VALIDATOR_COUNTS),
        "latency": latency_rows,
        "throughput": throughput_rows,
        "faultTolerance": fault_rows,
    }


def _write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    _require(bool(rows), f"No rows available for {path.name}")
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def write_summary(repository_root: Path) -> dict[str, Any]:
    summary = validate_and_summarize(repository_root)
    output_root = repository_root.resolve() / "outputs" / "processed"
    with (output_root / "besu_evidence_summary.json").open("w", encoding="utf-8") as handle:
        json.dump(summary, handle, indent=2)
        handle.write("\n")
    _write_csv(output_root / "besu_latency_manuscript.csv", summary["latency"])
    _write_csv(output_root / "besu_throughput_manuscript.csv", summary["throughput"])
    _write_csv(output_root / "besu_fault_manuscript.csv", summary["faultTolerance"])
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository-root", type=Path, default=Path.cwd())
    arguments = parser.parse_args()
    print(json.dumps(write_summary(arguments.repository_root), indent=2))


if __name__ == "__main__":
    main()
