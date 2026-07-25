from __future__ import annotations

from dataclasses import asdict, dataclass
from pathlib import Path
import json

from qiskit import QuantumCircuit, transpile
from qiskit_aer import AerSimulator
from qiskit_aer.noise import NoiseModel, ReadoutError, depolarizing_error


@dataclass(frozen=True)
class CalibrationProfile:
    name: str
    shots: int
    depolarizing_error: float
    readout_error: float
    seed: int
    correct_probabilities: dict[str, float]

    def p_correct(self, prep_basis: int, prep_bit: int, measurement: int) -> float:
        return self.correct_probabilities[f"{prep_basis}:{prep_bit}:{measurement}"]


def qt1_circuit(prep_basis: int, prep_bit: int, measurement: int) -> QuantumCircuit:
    """Build one BB84 preparation and Z, X, or Breidbart measurement circuit.

    measurement is 0 for Z, 1 for X, and 2 for the basis halfway between Z and X.
    """
    if prep_basis not in (0, 1) or prep_bit not in (0, 1) or measurement not in (0, 1, 2):
        raise ValueError("invalid QT1 circuit label")
    circuit = QuantumCircuit(1, 1, name=f"u{prep_basis}_t{prep_bit}_m{measurement}")
    if prep_bit:
        circuit.x(0)
    if prep_basis:
        circuit.h(0)
    if measurement == 1:
        circuit.h(0)
    elif measurement == 2:
        circuit.ry(-0.7853981633974483, 0)
    circuit.measure(0, 0)
    return circuit


def _noise_model(depolarizing_rate: float, readout_rate: float) -> NoiseModel | None:
    if depolarizing_rate == 0.0 and readout_rate == 0.0:
        return None
    model = NoiseModel()
    if depolarizing_rate:
        error = depolarizing_error(depolarizing_rate, 1)
        for gate in ("x", "h", "ry"):
            model.add_all_qubit_quantum_error(error, gate)
    if readout_rate:
        model.add_all_qubit_readout_error(
            ReadoutError([[1.0 - readout_rate, readout_rate], [readout_rate, 1.0 - readout_rate]])
        )
    return model


def calibrate_profile(
    name: str,
    shots: int,
    depolarizing_rate: float,
    readout_rate: float,
    seed: int,
) -> CalibrationProfile:
    circuits = [
        qt1_circuit(prep_basis, prep_bit, measurement)
        for prep_basis in (0, 1)
        for prep_bit in (0, 1)
        for measurement in (0, 1, 2)
    ]
    backend = AerSimulator(noise_model=_noise_model(depolarizing_rate, readout_rate))
    compiled = transpile(circuits, backend, optimization_level=0, seed_transpiler=seed)
    result = backend.run(compiled, shots=shots, seed_simulator=seed).result()
    probabilities: dict[str, float] = {}
    for index, circuit in enumerate(circuits):
        counts = result.get_counts(index)
        prep_basis = int(circuit.name[1])
        prep_bit = int(circuit.name[4])
        measurement = int(circuit.name[7])
        probabilities[f"{prep_basis}:{prep_bit}:{measurement}"] = counts.get(str(prep_bit), 0) / shots
    return CalibrationProfile(
        name=name,
        shots=shots,
        depolarizing_error=depolarizing_rate,
        readout_error=readout_rate,
        seed=seed,
        correct_probabilities=probabilities,
    )


def save_profiles(profiles: list[CalibrationProfile], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps([asdict(profile) for profile in profiles], indent=2), encoding="utf-8")


def load_profiles(path: Path) -> dict[str, CalibrationProfile]:
    records = json.loads(path.read_text(encoding="utf-8"))
    return {record["name"]: CalibrationProfile(**record) for record in records}
