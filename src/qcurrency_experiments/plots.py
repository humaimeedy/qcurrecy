from __future__ import annotations

from pathlib import Path
import csv

import matplotlib.pyplot as plt
import numpy as np


def read_csv(path: Path) -> list[dict]:
    with path.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def _save(figure: plt.Figure, output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    figure.savefig(output.with_suffix(".png"), dpi=300, bbox_inches="tight")
    figure.savefig(output.with_suffix(".pdf"), bbox_inches="tight")
    plt.close(figure)


def plot_security(records: list[dict], output: Path) -> None:
    figure, axis = plt.subplots(figsize=(6.8, 4.3))
    colors = {"breidbart": "#b22222", "random": "#6a3d9a"}
    markers = {"breidbart": "o", "random": "s"}
    for mode in ("breidbart", "random"):
        selected = [
            row for row in records if row["profile"] == "ideal" and row["mode"] == mode
        ]
        selected.sort(key=lambda row: int(row["token_size"]))
        x = [int(row["token_size"]) for row in selected]
        observed = [float(row["dual_accept_rate"]) for row in selected]
        upper = [float(row["dual_ci_high"]) for row in selected]
        nonzero_x = [size for size, rate in zip(x, observed) if rate > 0.0]
        nonzero_y = [rate for rate in observed if rate > 0.0]
        if nonzero_x:
            axis.scatter(
                nonzero_x,
                nonzero_y,
                marker=markers[mode],
                color=colors[mode],
                label=f"{mode.capitalize()} observed",
            )
        zero_points = [
            (size, bound)
            for size, rate, bound in zip(x, observed, upper)
            if rate == 0.0
        ]
        if zero_points:
            horizontal_offset = 0.97 if mode == "breidbart" else 1.03
            axis.scatter(
                [point[0] * horizontal_offset for point in zero_points],
                [point[1] for point in zero_points],
                marker="v",
                facecolors="none",
                edgecolors=colors[mode],
                label=f"{mode.capitalize()} 95% upper bound (0 observed)",
            )
        for size, rate, bound in zip(x, observed, upper):
            if rate == 0.0:
                axis.annotate(
                    f"{bound:.2g}",
                    (size * (0.97 if mode == "breidbart" else 1.03), bound),
                    xytext=(0, 8),
                    textcoords="offset points",
                    ha="center",
                    fontsize=7,
                )
    axis.set_xscale("log", base=2)
    axis.set_yscale("log")
    axis.set_xlabel("Prepared BB84 states per S-token, $N$")
    axis.set_ylabel("Dual-presentation acceptance probability")
    axis.grid(True, which="both", alpha=0.25)
    axis.legend()
    _save(figure, output)


def plot_noise(records: list[dict], output: Path) -> None:
    figure, axes = plt.subplots(1, 2, figsize=(9.0, 3.8))
    noise_rows = [
        row
        for row in records
        if row["mode"] == "honest"
        and float(row["detection_probability"]) == 0.9
        and int(row["token_size"]) == 2048
    ]
    profile_order = ["ideal", "moderate", "stressed"]
    qbers = [
        float(next(row["mean_intended_error_rate"] for row in noise_rows if row["profile"] == profile))
        for profile in profile_order
    ]
    axes[0].bar(profile_order, qbers, color=["#2ca02c", "#1f77b4", "#ff7f0e"])
    axes[0].axhline(0.08, color="#b22222", linestyle="--", label=r"$\gamma_{\rm err}=0.08$")
    axes[0].set_ylim(0.0, 0.09)
    axes[0].set_ylabel("Mean honest verification error rate")
    axes[0].set_title("Circuit-noise profiles")
    axes[0].legend()
    loss_rows = [
        row
        for row in records
        if row["profile"] == "moderate"
        and row["mode"] == "honest"
        and float(row["gamma_detection"]) == 0.4
    ]
    loss_rows.sort(key=lambda row: float(row["detection_probability"]))
    probabilities = [float(row["detection_probability"]) for row in loss_rows]
    axes[1].plot(
        probabilities,
        [float(row["abort_rate"]) for row in loss_rows],
        marker="o",
        color="#b22222",
        label="Abort",
    )
    axes[1].plot(
        probabilities,
        [float(row["intended_accept_rate"]) for row in loss_rows],
        marker="s",
        color="#1f77b4",
        label="Accept",
    )
    axes[1].set_ylim(0.0, 1.05)
    axes[1].set_xlabel("Detection probability")
    axes[1].set_title("Loss sensitivity")
    axes[1].legend()
    for axis in axes:
        axis.grid(True, alpha=0.25)
    _save(figure, output)


def plot_latency(records: list[dict], output: Path) -> None:
    figure, axis = plt.subplots(figsize=(6.8, 4.2))
    local = next(row for row in records if row["path"] == "local_qcurrency_api")
    classical = [row for row in records if row["path"] == "classical_online_api"]
    classical.sort(key=lambda row: float(row["injected_round_trip_ms"]))
    delays = [float(row["injected_round_trip_ms"]) for row in classical]
    axis.plot(
        delays,
        [float(row["median_ms"]) for row in classical],
        marker="o",
        label="Online state check",
        color="#b22222",
    )
    axis.axhline(
        float(local["median_ms"]),
        color="#1f77b4",
        linestyle="--",
        label="Q-Currency local verification",
    )
    axis.set_xlabel("Injected online round-trip delay (ms)")
    axis.set_ylabel("API median latency (ms)")
    axis.grid(True, alpha=0.25)
    axis.legend()
    _save(figure, output)


def plot_throughput(records: list[dict], output: Path) -> None:
    figure, axis = plt.subplots(figsize=(6.8, 4.2))
    selected = [row for row in records if row["path"] == "direct_local_verification"]
    selected.sort(key=lambda row: int(row["token_size"]))
    axis.plot(
        [int(row["token_size"]) for row in selected],
        [float(row["throughput_per_second"]) for row in selected],
        marker="o",
        color="#1f77b4",
    )
    axis.set_xscale("log", base=2)
    axis.set_yscale("log")
    axis.set_xlabel("Prepared BB84 states per S-token, $N$")
    axis.set_ylabel("Local verifications per second")
    axis.grid(True, which="both", alpha=0.25)
    _save(figure, output)


def plot_multi_recipient_security(records: list[dict], output: Path) -> None:
    figure, axes = plt.subplots(1, 2, figsize=(10.0, 4.0))
    token_sizes = sorted({int(row["token_size"]) for row in records})
    for token_size in token_sizes:
        honest = sorted(
            [
                row
                for row in records
                if row["mode"] == "honest"
                and int(row["token_size"]) == token_size
            ],
            key=lambda row: int(row["recipient_count"]),
        )
        attack = sorted(
            [
                row
                for row in records
                if row["mode"] == "breidbart"
                and int(row["token_size"]) == token_size
            ],
            key=lambda row: int(row["recipient_count"]),
        )
        axes[0].plot(
            [int(row["recipient_count"]) for row in honest],
            [float(row["intended_accept_rate"]) for row in honest],
            marker="o",
            label=f"N={token_size:,}",
        )
        attack_y = [
            float(row["dual_accept_rate"])
            if float(row["dual_accept_rate"]) > 0.0
            else float(row["dual_ci_high"])
            for row in attack
        ]
        axes[1].plot(
            [int(row["recipient_count"]) for row in attack],
            attack_y,
            marker="s",
            label=f"N={token_size:,}",
        )

    axes[0].set_ylim(-0.03, 1.03)
    axes[0].set_xlabel("Possible recipients, $J$")
    axes[0].set_ylabel("Intended-recipient acceptance")
    axes[0].set_title("(a) Honest correctness")
    axes[1].set_yscale("log")
    axes[1].set_xlabel("Possible recipients, $J$")
    axes[1].set_ylabel("Conflict probability or 95% upper endpoint")
    axes[1].set_title("(b) Breidbart conflicting presentation")
    for axis in axes:
        axis.set_xticks([2, 3, 5, 7])
        axis.grid(True, which="both", alpha=0.22)
        axis.legend(fontsize=8)
    figure.tight_layout()
    _save(figure, output)


def plot_multi_recipient_scaling(records: list[dict], output: Path) -> None:
    figure, axes = plt.subplots(1, 2, figsize=(10.0, 4.0))
    token_sizes = sorted({int(row["token_size"]) for row in records})
    for token_size in token_sizes:
        selected = sorted(
            [row for row in records if int(row["token_size"]) == token_size],
            key=lambda row: int(row["recipient_count"]),
        )
        axes[0].plot(
            [int(row["recipient_count"]) for row in selected],
            [int(row["total_quantum_states"]) for row in selected],
            marker="o",
            label=f"N={token_size:,}",
        )

    timing = sorted(
        [row for row in records if int(row["token_size"]) == 2048],
        key=lambda row: int(row["recipient_count"]),
    )
    axes[1].plot(
        [int(row["recipient_count"]) for row in timing],
        [float(row["preparation_median_ms"]) for row in timing],
        marker="o",
        label="Preparation",
        color="#b22222",
    )
    axes[1].plot(
        [int(row["recipient_count"]) for row in timing],
        [float(row["verification_median_ms"]) for row in timing],
        marker="s",
        label="Selected-recipient verification",
        color="#1f77b4",
    )
    axes[0].set_yscale("log", base=2)
    axes[0].set_xlabel("Possible recipients, $J$")
    axes[0].set_ylabel("Total prepared quantum states, $M N$")
    axes[0].set_title("(a) Quantum-state resource scaling")
    axes[1].set_yscale("log")
    axes[1].set_xlabel("Possible recipients, $J$")
    axes[1].set_ylabel("Median local time (ms)")
    axes[1].set_title("(b) Measured time at $N=2{,}048$")
    for axis in axes:
        axis.set_xticks([2, 3, 5, 7])
        axis.grid(True, which="both", alpha=0.22)
        axis.legend(fontsize=8)
    figure.tight_layout()
    _save(figure, output)


def plot_targeted_adjacent_security(
    analytic_records: list[dict],
    empirical_records: list[dict],
    output: Path,
) -> None:
    """Plot the calibrated pair-aware attack calculation and Monte Carlo check."""
    figure, axes = plt.subplots(1, 2, figsize=(10.0, 4.0))
    calculated_pair = sorted(
        [row for row in analytic_records if int(row["recipient_count"]) == 2],
        key=lambda row: int(row["token_size"]),
    )
    axes[0].plot(
        [int(row["token_size"]) for row in calculated_pair],
        [float(row["adjacent_conflict_probability"]) for row in calculated_pair],
        marker="o",
        markersize=3.5,
        color="#1f77b4",
        label="Targeted adjacent pair",
    )
    for tolerance in (1e-3, 1e-6, 1e-9):
        axes[0].axhline(
            tolerance,
            color="#777777",
            linewidth=0.8,
            linestyle="--",
        )
        axes[0].annotate(
            f"$10^{{{int(np.log10(tolerance))}}}$",
            (64, tolerance),
            xytext=(4, 3),
            textcoords="offset points",
            fontsize=7,
            color="#555555",
        )

    axes[0].set_xscale("log", base=2)
    axes[0].set_yscale("log")
    axes[0].set_xlabel("States per QT1 block, $N$")
    axes[0].set_ylabel("Calculated conflicting-acceptance probability")
    axes[0].set_title("(a) Pair-aware calculation under moderate noise")
    axes[0].legend(fontsize=8)

    empirical = sorted(
        [row for row in empirical_records if int(row["recipient_count"]) == 2],
        key=lambda row: int(row["token_size"]),
    )
    x_values = [int(row["token_size"]) for row in empirical]
    analytic_values = [float(row["analytic_conflict_probability"]) for row in empirical]
    observed_nonzero = [row for row in empirical if float(row["dual_accept_rate"]) > 0.0]
    observed_zero = [row for row in empirical if float(row["dual_accept_rate"]) == 0.0]
    axes[1].plot(
        x_values,
        analytic_values,
        color="#1f77b4",
        marker="o",
        label="Calculated",
    )
    if observed_nonzero:
        centers = [float(row["dual_accept_rate"]) for row in observed_nonzero]
        axes[1].errorbar(
            [int(row["token_size"]) for row in observed_nonzero],
            centers,
            yerr=[
                [
                    center - float(row["dual_ci_low"])
                    for center, row in zip(centers, observed_nonzero)
                ],
                [
                    float(row["dual_ci_high"]) - center
                    for center, row in zip(centers, observed_nonzero)
                ],
            ],
            fmt="s",
            capsize=3,
            color="#b22222",
            label="10,000-trial estimate (95% Wilson interval)",
        )
    if observed_zero:
        axes[1].scatter(
            [int(row["token_size"]) for row in observed_zero],
            [float(row["dual_ci_high"]) for row in observed_zero],
            marker="v",
            facecolors="none",
            edgecolors="#b22222",
            label="95% upper endpoint (zero observed)",
        )
    axes[1].set_xscale("log", base=2)
    axes[1].set_yscale("log")
    axes[1].set_xlabel("States per QT1 block, $N$")
    axes[1].set_ylabel("Conflicting-acceptance probability")
    axes[1].set_title("(b) Calculation and empirical check ($J=2$)")
    axes[1].legend(fontsize=7.5)

    for axis in axes:
        axis.grid(True, which="both", alpha=0.22)
    figure.tight_layout()
    _save(figure, output)


def generate_all(output_root: Path) -> None:
    size_records = read_csv(output_root / "processed" / "size_attack_sweep.csv")
    noise_records = read_csv(output_root / "processed" / "noise_loss_sweep.csv")
    latency_records = read_csv(output_root / "processed" / "api_latency.csv")
    throughput_records = read_csv(output_root / "processed" / "direct_throughput.csv")
    recipient_records = read_csv(
        output_root / "processed" / "recipient_scaling_sweep.csv"
    )
    recipient_resource_records = read_csv(
        output_root / "processed" / "recipient_resource_scaling.csv"
    )
    figure_root = output_root / "figures"
    plot_security(size_records, figure_root / "dual_presentation_security")
    plot_noise(noise_records, figure_root / "noise_and_loss")
    plot_latency(latency_records, figure_root / "latency_comparison")
    plot_throughput(throughput_records, figure_root / "verification_throughput")
    plot_multi_recipient_security(
        recipient_records,
        figure_root / "multi_recipient_security",
    )
    plot_multi_recipient_scaling(
        recipient_resource_records,
        figure_root / "multi_recipient_scaling",
    )
    plot_protocol_summary(
        size_records,
        noise_records,
        read_csv(output_root / "processed" / "threshold_tradeoff.csv"),
        figure_root / "protocol_evaluation",
    )
    plot_performance_summary(
        latency_records,
        throughput_records,
        figure_root / "system_performance",
    )


def plot_protocol_summary(
    size_records: list[dict],
    noise_records: list[dict],
    threshold_records: list[dict],
    output: Path,
) -> None:
    figure, axes = plt.subplots(2, 2, figsize=(10.0, 7.2))

    moderate = [
        row for row in size_records if row["profile"] == "moderate"
    ]
    honest = sorted(
        [row for row in moderate if row["mode"] == "honest"],
        key=lambda row: int(row["token_size"]),
    )
    attack = sorted(
        [row for row in moderate if row["mode"] == "breidbart"],
        key=lambda row: int(row["token_size"]),
    )
    sizes = [int(row["token_size"]) for row in honest]
    axes[0, 0].plot(
        sizes,
        [float(row["intended_accept_rate"]) for row in honest],
        marker="o",
        color="#1f77b4",
        label="Honest acceptance",
    )
    axes[0, 0].plot(
        sizes,
        [float(row["dual_accept_rate"]) for row in attack],
        marker="s",
        color="#b22222",
        label="Breidbart dual acceptance",
    )
    axes[0, 0].set_xscale("log", base=2)
    axes[0, 0].set_ylim(-0.03, 1.05)
    axes[0, 0].set_xlabel("Token size, $N$")
    axes[0, 0].set_ylabel("Observed probability")
    axes[0, 0].set_title("(a) Correctness and dual presentation")
    axes[0, 0].legend(fontsize=8)

    honest_threshold = sorted(
        [row for row in threshold_records if row["mode"] == "honest"],
        key=lambda row: float(row["gamma_error"]),
    )
    attack_threshold = sorted(
        [row for row in threshold_records if row["mode"] == "breidbart"],
        key=lambda row: float(row["gamma_error"]),
    )
    thresholds = [float(row["gamma_error"]) for row in honest_threshold]
    axes[0, 1].plot(
        thresholds,
        [float(row["intended_accept_rate"]) for row in honest_threshold],
        marker="o",
        color="#1f77b4",
        label="Honest acceptance",
    )
    axes[0, 1].plot(
        thresholds,
        [float(row["dual_accept_rate"]) for row in attack_threshold],
        marker="s",
        color="#b22222",
        label="Breidbart dual acceptance",
    )
    axes[0, 1].axvline(0.08, color="#333333", linestyle="--", label="Selected threshold")
    axes[0, 1].set_ylim(-0.03, 1.05)
    axes[0, 1].set_xlabel(r"Error threshold, $\gamma_{\rm err}$")
    axes[0, 1].set_ylabel("Observed probability")
    axes[0, 1].set_title("(b) Threshold trade-off ($N=512$)")
    axes[0, 1].legend(fontsize=8)

    profile_order = ["ideal", "moderate", "stressed"]
    noise_rows = [
        row
        for row in noise_records
        if row["mode"] == "honest"
        and float(row["detection_probability"]) == 0.9
        and int(row["token_size"]) == 2048
    ]
    qbers = [
        float(next(row["mean_intended_error_rate"] for row in noise_rows if row["profile"] == profile))
        for profile in profile_order
    ]
    axes[1, 0].bar(profile_order, qbers, color=["#2ca02c", "#1f77b4", "#ff7f0e"])
    axes[1, 0].axhline(0.08, color="#b22222", linestyle="--", label="Acceptance threshold")
    axes[1, 0].set_ylim(0.0, 0.09)
    axes[1, 0].set_ylabel("Mean honest error rate")
    axes[1, 0].set_title("(c) Aer-calibrated noise")
    axes[1, 0].legend(fontsize=8)

    loss_rows = [
        row
        for row in noise_records
        if row["profile"] == "moderate"
        and row["mode"] == "honest"
        and float(row["gamma_detection"]) == 0.4
    ]
    loss_rows.sort(key=lambda row: float(row["detection_probability"]))
    probabilities = [float(row["detection_probability"]) for row in loss_rows]
    axes[1, 1].plot(
        probabilities,
        [float(row["abort_rate"]) for row in loss_rows],
        marker="o",
        color="#b22222",
        label="Abort",
    )
    axes[1, 1].plot(
        probabilities,
        [float(row["intended_accept_rate"]) for row in loss_rows],
        marker="s",
        color="#1f77b4",
        label="Accept",
    )
    axes[1, 1].axvline(0.4, color="#333333", linestyle="--", label="Detection threshold")
    axes[1, 1].set_ylim(-0.03, 1.05)
    axes[1, 1].set_xlabel("Detection probability")
    axes[1, 1].set_ylabel("Observed probability")
    axes[1, 1].set_title("(d) Loss sensitivity ($N=2048$)")
    axes[1, 1].legend(fontsize=8)

    for axis in axes.flat:
        axis.grid(True, alpha=0.22)
    figure.tight_layout()
    _save(figure, output)


def plot_performance_summary(
    latency_records: list[dict],
    throughput_records: list[dict],
    output: Path,
) -> None:
    figure, axes = plt.subplots(1, 2, figsize=(10.0, 3.9))
    direct = sorted(
        [row for row in throughput_records if row["path"] == "direct_local_verification"],
        key=lambda row: int(row["token_size"]),
    )
    axes[0].plot(
        [int(row["token_size"]) for row in direct],
        [float(row["throughput_per_second"]) for row in direct],
        marker="o",
        color="#1f77b4",
    )
    axes[0].set_xscale("log", base=2)
    axes[0].set_yscale("log")
    axes[0].set_xlabel("Token size, $N$")
    axes[0].set_ylabel("Local verifications per second")
    axes[0].set_title("(a) Direct verification throughput")

    local = next(row for row in latency_records if row["path"] == "local_qcurrency_api")
    online = sorted(
        [row for row in latency_records if row["path"] == "classical_online_api"],
        key=lambda row: float(row["injected_round_trip_ms"]),
    )
    axes[1].plot(
        [float(row["injected_round_trip_ms"]) for row in online],
        [float(row["median_ms"]) for row in online],
        marker="o",
        color="#b22222",
        label="Online state check",
    )
    axes[1].axhline(
        float(local["median_ms"]),
        color="#1f77b4",
        linestyle="--",
        label="Local S-token verification",
    )
    axes[1].set_xlabel("Injected online round-trip delay (ms)")
    axes[1].set_ylabel("Median API latency (ms)")
    axes[1].set_title("(b) Local versus online decision")
    axes[1].legend(fontsize=8)

    for axis in axes:
        axis.grid(True, which="both", alpha=0.22)
    figure.tight_layout()
    _save(figure, output)
