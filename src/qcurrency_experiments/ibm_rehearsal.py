from __future__ import annotations

from pathlib import Path
import argparse
import json

from qiskit import transpile
from qiskit_aer import AerSimulator
import yaml

from .aer_calibration import qt1_circuit


MEASUREMENT = {"z": 0, "x": 1, "breidbart": 2}
ROOT = Path(__file__).resolve().parents[2]


def build_workload() -> tuple[list, dict]:
    config = yaml.safe_load((ROOT / "configs" / "experiment.yaml").read_text(encoding="utf-8"))
    records = config["ibm"]["circuits"]
    circuits = [
        qt1_circuit(
            record["prep_basis"],
            record["prep_bit"],
            MEASUREMENT[record["measurement"]],
        )
        for record in records
    ]
    return circuits, config


def rehearse() -> dict:
    circuits, config = build_workload()
    backend = AerSimulator()
    compiled = transpile(
        circuits,
        backend,
        optimization_level=config["ibm"]["optimization_level"],
        seed_transpiler=config["seed"],
    )
    result = backend.run(
        compiled,
        shots=config["ibm"]["shots"],
        seed_simulator=config["seed"],
    ).result()
    return {
        "executed_on": "qiskit_aer",
        "circuits": len(circuits),
        "shots_per_circuit": config["ibm"]["shots"],
        "total_shots": len(circuits) * config["ibm"]["shots"],
        "max_depth": max(circuit.depth() for circuit in compiled),
        "counts": [result.get_counts(index) for index in range(len(circuits))],
        "qpu_execution_not_performed": True,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--output",
        type=Path,
        default=ROOT / "outputs" / "processed" / "ibm_rehearsal.json",
    )
    args = parser.parse_args()
    record = rehearse()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(record, indent=2), encoding="utf-8")
    print(json.dumps(record, indent=2))


if __name__ == "__main__":
    main()
