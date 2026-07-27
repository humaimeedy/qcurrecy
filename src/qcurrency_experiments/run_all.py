from __future__ import annotations

from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path
import hashlib
import json
import platform
import sys

import yaml

from .aer_calibration import calibrate_profile, save_profiles
from .benchmark import (
    benchmark_direct,
    benchmark_multi_recipient_resources,
    run_api_benchmark,
)
from .plots import generate_all
from .qt1 import derive_minimum_check_count
from .simulation import (
    simulate_condition,
    simulate_multi_recipient_condition,
    write_csv,
)


ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "configs" / "experiment.yaml"
OUTPUT_ROOT = ROOT / "outputs"


def load_config() -> dict:
    return yaml.safe_load(CONFIG_PATH.read_text(encoding="utf-8"))


def calibrate(config: dict):
    calibration = config["calibration"]
    profiles = []
    for offset, record in enumerate(calibration["profiles"]):
        profiles.append(
            calibrate_profile(
                record["name"],
                calibration["shots"],
                record["depolarizing_error"],
                record["readout_error"],
                config["seed"] + offset,
            )
        )
    save_profiles(profiles, OUTPUT_ROOT / "raw" / "aer_calibration.json")
    return {profile.name: profile for profile in profiles}


def run_simulations(config: dict, profiles: dict) -> None:
    protocol = config["protocol"]
    simulation = config["simulation"]
    token_sizes = protocol["token_sizes"]
    size_records: list[dict] = []
    condition = 0
    maximum_shortfall_probability = protocol["maximum_check_shortfall_probability"]
    for profile_name in ("ideal", "moderate"):
        for token_size in token_sizes:
            minimum_check_count = derive_minimum_check_count(
                token_size,
                protocol["gamma_detection"],
                maximum_shortfall_probability,
            )
            trials = (
                simulation["trials"]["large"]
                if token_size >= simulation["large_size_cutoff"]
                else simulation["trials"]["small"]
            )
            for mode in ("honest", "breidbart", "random"):
                size_records.append(
                    simulate_condition(
                        token_size=token_size,
                        trials=trials,
                        detection_probability=protocol["detection_probability"],
                        gamma_detection=protocol["gamma_detection"],
                        gamma_error=protocol["gamma_error"],
                        minimum_check_count=minimum_check_count,
                        mode=mode,
                        profile=profiles[profile_name],
                        seed=config["seed"] + 1000 + condition,
                    )
                )
                condition += 1
    write_csv(size_records, OUTPUT_ROOT / "processed" / "size_attack_sweep.csv")

    recipient_records: list[dict] = []
    recipient_pair_records: list[dict] = []
    for recipient_count in protocol["recipient_counts"]:
        for token_size in token_sizes:
            minimum_check_count = derive_minimum_check_count(
                token_size,
                protocol["gamma_detection"],
                maximum_shortfall_probability,
            )
            trials = (
                simulation["trials"]["large"]
                if token_size >= simulation["large_size_cutoff"]
                else simulation["trials"]["small"]
            )
            for mode in ("honest", "breidbart", "random"):
                summary, pairs = simulate_multi_recipient_condition(
                    token_size=token_size,
                    recipient_count=recipient_count,
                    trials=trials,
                    detection_probability=protocol["detection_probability"],
                    gamma_detection=protocol["gamma_detection"],
                    gamma_error=protocol["gamma_error"],
                    minimum_check_count=minimum_check_count,
                    mode=mode,
                    profile=profiles["moderate"],
                    seed=config["seed"] + 1500 + condition,
                )
                recipient_records.append(summary)
                recipient_pair_records.extend(pairs)
                condition += 1
    write_csv(
        recipient_records,
        OUTPUT_ROOT / "processed" / "recipient_scaling_sweep.csv",
    )
    write_csv(
        recipient_pair_records,
        OUTPUT_ROOT / "processed" / "recipient_pair_sweep.csv",
    )

    noise_loss_records: list[dict] = []
    for profile_name in ("ideal", "moderate", "stressed"):
        minimum_check_count = derive_minimum_check_count(
            2048,
            protocol["gamma_detection"],
            maximum_shortfall_probability,
        )
        noise_loss_records.append(
            simulate_condition(
                token_size=2048,
                trials=simulation["trials"]["small"],
                detection_probability=protocol["detection_probability"],
                gamma_detection=protocol["gamma_detection"],
                gamma_error=protocol["gamma_error"],
                minimum_check_count=minimum_check_count,
                mode="honest",
                profile=profiles[profile_name],
                seed=config["seed"] + 2000 + condition,
            )
        )
        condition += 1
    for probability in simulation["loss_probabilities"]:
        minimum_check_count = derive_minimum_check_count(
            2048,
            simulation["loss_gamma_detection"],
            maximum_shortfall_probability,
        )
        noise_loss_records.append(
            simulate_condition(
                token_size=2048,
                trials=simulation["trials"]["small"],
                detection_probability=probability,
                gamma_detection=simulation["loss_gamma_detection"],
                gamma_error=protocol["gamma_error"],
                minimum_check_count=minimum_check_count,
                mode="honest",
                profile=profiles["moderate"],
                seed=config["seed"] + 3000 + condition,
            )
        )
        condition += 1
    write_csv(noise_loss_records, OUTPUT_ROOT / "processed" / "noise_loss_sweep.csv")

    threshold_records: list[dict] = []
    for threshold in simulation["error_thresholds"]:
        minimum_check_count = derive_minimum_check_count(
            simulation["threshold_token_size"],
            protocol["gamma_detection"],
            maximum_shortfall_probability,
        )
        for mode in ("honest", "breidbart"):
            threshold_records.append(
                simulate_condition(
                    token_size=simulation["threshold_token_size"],
                    trials=simulation["threshold_trials"],
                    detection_probability=protocol["detection_probability"],
                    gamma_detection=protocol["gamma_detection"],
                    gamma_error=threshold,
                    minimum_check_count=minimum_check_count,
                    mode=mode,
                    profile=profiles["moderate"],
                    seed=config["seed"] + 4000 + condition,
                )
            )
            condition += 1
    write_csv(threshold_records, OUTPUT_ROOT / "processed" / "threshold_tradeoff.csv")


def run_benchmarks(config: dict, profiles: dict) -> None:
    protocol = config["protocol"]
    benchmark = config["benchmark"]
    direct = benchmark_direct(
        profile=profiles["moderate"],
        token_sizes=benchmark["token_sizes"],
        repetitions=benchmark["direct_repetitions"],
        seed=config["seed"] + 5000,
        gamma_detection=protocol["gamma_detection"],
        gamma_error=protocol["gamma_error"],
        detection_probability=protocol["detection_probability"],
        maximum_check_shortfall_probability=protocol[
            "maximum_check_shortfall_probability"
        ],
    )
    write_csv(direct, OUTPUT_ROOT / "processed" / "direct_throughput.csv")
    recipient_resources = benchmark_multi_recipient_resources(
        profile=profiles["moderate"],
        recipient_counts=protocol["recipient_counts"],
        token_sizes=benchmark["token_sizes"],
        repetitions=benchmark["recipient_scaling_repetitions"],
        seed=config["seed"] + 5500,
        gamma_detection=protocol["gamma_detection"],
        gamma_error=protocol["gamma_error"],
        detection_probability=protocol["detection_probability"],
        maximum_check_shortfall_probability=protocol[
            "maximum_check_shortfall_probability"
        ],
    )
    write_csv(
        recipient_resources,
        OUTPUT_ROOT / "processed" / "recipient_resource_scaling.csv",
    )
    api = run_api_benchmark(
        profile=profiles["moderate"],
        repetitions=benchmark["api_repetitions"],
        seed=config["seed"] + 6000,
        token_size=2048,
        gamma_detection=protocol["gamma_detection"],
        gamma_error=protocol["gamma_error"],
        detection_probability=protocol["detection_probability"],
        maximum_check_shortfall_probability=protocol[
            "maximum_check_shortfall_probability"
        ],
        injected_round_trip_ms=benchmark["injected_round_trip_ms"],
    )
    write_csv(api, OUTPUT_ROOT / "processed" / "api_latency.csv")


def write_metadata(config: dict) -> None:
    metadata = {
        "experiment_id": config["experiment_id"],
        "completed_utc": datetime.now(timezone.utc).isoformat(),
        "config_sha256": hashlib.sha256(CONFIG_PATH.read_bytes()).hexdigest(),
        "python": sys.version,
        "platform": platform.platform(),
        "processor": platform.processor(),
        "packages": {
            package: version(package)
            for package in (
                "qiskit",
                "qiskit-aer",
                "qiskit-ibm-runtime",
                "numpy",
                "scipy",
                "fastapi",
                "httpx",
                "matplotlib",
            )
            if package != "qiskit-ibm-runtime" or _package_available(package)
        },
    }
    path = OUTPUT_ROOT / "metadata" / "environment.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")


def _package_available(package: str) -> bool:
    try:
        version(package)
    except Exception:
        return False
    return True


def main() -> None:
    config = load_config()
    profiles = calibrate(config)
    run_simulations(config, profiles)
    run_benchmarks(config, profiles)
    generate_all(OUTPUT_ROOT)
    write_metadata(config)
    print(f"Completed {config['experiment_id']}")


if __name__ == "__main__":
    main()
