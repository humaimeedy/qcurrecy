from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import argparse
import json

from qiskit.transpiler.preset_passmanagers import generate_preset_pass_manager
import yaml

from .ibm_rehearsal import ROOT, build_workload
from .statistics import wilson_interval


def saved_account_summary() -> dict:
    try:
        from qiskit_ibm_runtime import QiskitRuntimeService
    except ImportError:
        return {"runtime_client_installed": False, "saved_accounts": []}
    accounts = QiskitRuntimeService.saved_accounts()
    safe_accounts = []
    for name, record in accounts.items():
        safe_accounts.append(
            {
                "name": name,
                "channel": record.get("channel"),
                "instance_configured": bool(record.get("instance")),
                "is_default_account": bool(record.get("is_default_account")),
            }
        )
    return {"runtime_client_installed": True, "saved_accounts": safe_accounts}


def analyze_counts(counts: list[dict[str, int]], config: dict) -> dict:
    workload = config["ibm"]["circuits"]
    if len(counts) != len(workload):
        raise ValueError("hardware counts do not match the configured workload")

    circuit_results = []
    for specification, circuit_counts in zip(workload, counts, strict=True):
        shots = sum(circuit_counts.values())
        correct_count = circuit_counts.get(str(specification["prep_bit"]), 0)
        circuit_results.append(
            {
                **specification,
                "shots": shots,
                "correct_count": correct_count,
                "correct_rate": correct_count / shots,
            }
        )

    matched = [
        record
        for record in circuit_results
        if (record["prep_basis"] == 0 and record["measurement"] == "z")
        or (record["prep_basis"] == 1 and record["measurement"] == "x")
    ]
    breidbart = [
        record for record in circuit_results if record["measurement"] == "breidbart"
    ]

    def aggregate(records: list[dict]) -> dict:
        shots = sum(record["shots"] for record in records)
        correct = sum(record["correct_count"] for record in records)
        interval = wilson_interval(correct, shots)
        return {
            "circuits": len(records),
            "shots": shots,
            "correct_count": correct,
            "error_count": shots - correct,
            "correct_rate": correct / shots,
            "error_rate": (shots - correct) / shots,
            "wilson_95_correct_rate": list(interval),
        }

    return {
        "per_circuit": circuit_results,
        "matched_basis": aggregate(matched),
        "breidbart": {
            **aggregate(breidbart),
            "ideal_correct_rate": 0.8535533905932737,
        },
    }


def execute(output: Path) -> dict:
    from qiskit_ibm_runtime import QiskitRuntimeService, SamplerV2

    circuits, config = build_workload()
    service = QiskitRuntimeService(name="qcurrency-open")
    backend = service.least_busy(operational=True, simulator=False)
    pass_manager = generate_preset_pass_manager(
        backend=backend,
        optimization_level=config["ibm"]["optimization_level"],
    )
    isa_circuits = [pass_manager.run(circuit) for circuit in circuits]
    sampler = SamplerV2(
        mode=backend,
        options={"max_execution_time": config["ibm"]["max_execution_time_seconds"]},
    )
    job = sampler.run(isa_circuits, shots=config["ibm"]["shots"])
    result = job.result()
    counts = [publication.data.c.get_counts() for publication in result]
    record = {
        "executed_on": backend.name,
        "job_id": job.job_id(),
        "submitted_utc": datetime.now(timezone.utc).isoformat(),
        "circuits": len(circuits),
        "shots_per_circuit": config["ibm"]["shots"],
        "counts": counts,
        "analysis": analyze_counts(counts, config),
        "job_metrics": job.metrics(),
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(record, indent=2, default=str), encoding="utf-8")
    return record


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Inspect saved IBM credentials or execute the rehearsed six-circuit workload."
    )
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--execute", action="store_true")
    action.add_argument("--summarize-existing", action="store_true")
    parser.add_argument(
        "--output",
        type=Path,
        default=ROOT / "outputs" / "processed" / "ibm_hardware.json",
    )
    args = parser.parse_args()
    if args.summarize_existing:
        record = json.loads(args.output.read_text(encoding="utf-8"))
        _, config = build_workload()
        record["analysis"] = analyze_counts(record["counts"], config)
        args.output.write_text(
            json.dumps(record, indent=2, default=str), encoding="utf-8"
        )
        print(json.dumps(record, indent=2, default=str))
        return
    if not args.execute:
        print(json.dumps(saved_account_summary(), indent=2))
        return
    print(json.dumps(execute(args.output), indent=2, default=str))


if __name__ == "__main__":
    main()
