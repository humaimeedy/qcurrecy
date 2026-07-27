from __future__ import annotations

import asyncio
from time import perf_counter_ns

import httpx
import numpy as np

from .aer_calibration import CalibrationProfile
from .api import (
    ExperimentService,
    PrepareRequest,
    PresentRequest,
    RouteRequest,
    VerifyRequest,
    create_app,
)
from .qt1 import (
    derive_minimum_check_count,
    prepare_presentation,
    route_width_for_recipient_count,
    verify,
)
from .statistics import percentile


def benchmark_direct(
    profile: CalibrationProfile,
    token_sizes: list[int],
    repetitions: int,
    seed: int,
    gamma_detection: float,
    gamma_error: float,
    detection_probability: float,
    maximum_check_shortfall_probability: float,
    recipient_count: int = 2,
) -> list[dict]:
    service = ExperimentService({profile.name: profile})
    records: list[dict] = []
    eligible_recipients = list(range(recipient_count))
    route_width = route_width_for_recipient_count(recipient_count)
    for offset, token_size in enumerate(token_sizes):
        minimum_check_count = derive_minimum_check_count(
            token_size,
            gamma_detection,
            maximum_check_shortfall_probability,
        )
        prepared = service.prepare(
            PrepareRequest(
                token_size=token_size,
                detection_probability=detection_probability,
                gamma_detection=gamma_detection,
                gamma_error=gamma_error,
                minimum_check_count=minimum_check_count,
                eligible_recipients=eligible_recipients,
                profile=profile.name,
                mode="honest",
                seed=seed + offset,
            )
        )
        presented = service.present(
            PresentRequest(
                token_id=prepared.token_id,
                intended_recipient=0,
            )
        )
        service.route(
            RouteRequest(
                token_id=prepared.token_id,
                routing_vector=presented.routing_vector,
            )
        )
        request = VerifyRequest(
            presentation_id=presented.presentation_id,
            recipient=0,
        )
        samples_us: list[float] = []
        for _ in range(repetitions):
            start = perf_counter_ns()
            service.verify(request)
            samples_us.append((perf_counter_ns() - start) / 1000.0)
        mean_us = float(np.mean(samples_us))
        records.append(
            {
                "path": "direct_local_verification",
                "recipient_count": recipient_count,
                "route_width": route_width,
                "token_size": token_size,
                "total_quantum_states": route_width * token_size,
                "repetitions": repetitions,
                "mean_ms": mean_us / 1000.0,
                "median_ms": percentile(samples_us, 0.5) / 1000.0,
                "p95_ms": percentile(samples_us, 0.95) / 1000.0,
                "throughput_per_second": 1_000_000.0 / mean_us,
            }
        )
    return records


def benchmark_multi_recipient_resources(
    *,
    profile: CalibrationProfile,
    recipient_counts: list[int],
    token_sizes: list[int],
    repetitions: int,
    seed: int,
    gamma_detection: float,
    gamma_error: float,
    detection_probability: float,
    maximum_check_shortfall_probability: float,
) -> list[dict]:
    """Measure preparation and selected-recipient verification across J and N."""
    records: list[dict] = []
    condition = 0
    for recipient_count in recipient_counts:
        route_width = route_width_for_recipient_count(recipient_count)
        for token_size in token_sizes:
            minimum_check_count = derive_minimum_check_count(
                token_size,
                gamma_detection,
                maximum_check_shortfall_probability,
            )
            preparation_samples_us: list[float] = []
            verification_samples_us: list[float] = []
            accepted_repetitions = 0
            transcript_bytes = 0
            for repetition in range(repetitions):
                rng = np.random.default_rng(seed + condition * 100_000 + repetition)
                start = perf_counter_ns()
                prepared = prepare_presentation(
                    token_size,
                    detection_probability,
                    profile,
                    rng,
                    "honest",
                    recipient_count,
                )
                preparation_samples_us.append((perf_counter_ns() - start) / 1000.0)
                presentation = prepared.route(recipient_count - 1)
                start = perf_counter_ns()
                result = verify(
                    presentation,
                    recipient_count - 1,
                    gamma_detection,
                    gamma_error,
                    minimum_check_count,
                )
                verification_samples_us.append((perf_counter_ns() - start) / 1000.0)
                accepted_repetitions += int(result.accepted)
                transcript_bytes = (
                    prepared.prep_basis.nbytes
                    + prepared.prep_bit.nbytes
                    + prepared.detected.nbytes
                    + prepared.outcomes.nbytes
                    + prepared.routing_mask.nbytes
                    + 1
                )
            records.append(
                {
                    "profile": profile.name,
                    "recipient_count": recipient_count,
                    "route_width": route_width,
                    "token_size": token_size,
                    "total_quantum_states": route_width * token_size,
                    "routing_instruction_bytes": 1,
                    "holder_transcript_bytes": transcript_bytes,
                    "repetitions": repetitions,
                    "accepted_repetitions": accepted_repetitions,
                    "honest_accept_rate": accepted_repetitions / repetitions,
                    "preparation_mean_ms": float(np.mean(preparation_samples_us)) / 1000.0,
                    "preparation_median_ms": percentile(preparation_samples_us, 0.5)
                    / 1000.0,
                    "preparation_p95_ms": percentile(preparation_samples_us, 0.95)
                    / 1000.0,
                    "verification_mean_ms": float(np.mean(verification_samples_us))
                    / 1000.0,
                    "verification_median_ms": percentile(verification_samples_us, 0.5)
                    / 1000.0,
                    "verification_p95_ms": percentile(verification_samples_us, 0.95)
                    / 1000.0,
                    "verification_throughput_per_second": 1_000_000.0
                    / float(np.mean(verification_samples_us)),
                }
            )
            condition += 1
    return records


async def benchmark_api(
    profile: CalibrationProfile,
    repetitions: int,
    seed: int,
    token_size: int,
    gamma_detection: float,
    gamma_error: float,
    detection_probability: float,
    maximum_check_shortfall_probability: float,
    injected_round_trip_ms: list[int],
    recipient_count: int = 2,
) -> list[dict]:
    app = create_app({profile.name: profile})
    transport = httpx.ASGITransport(app=app)
    records: list[dict] = []
    minimum_check_count = derive_minimum_check_count(
        token_size,
        gamma_detection,
        maximum_check_shortfall_probability,
    )
    route_width = route_width_for_recipient_count(recipient_count)
    async with httpx.AsyncClient(transport=transport, base_url="http://experiment") as client:
        prep_response = await client.post(
            "/prepare",
            json={
                "token_size": token_size,
                "detection_probability": detection_probability,
                "gamma_detection": gamma_detection,
                "gamma_error": gamma_error,
                "minimum_check_count": minimum_check_count,
                "eligible_recipients": list(range(recipient_count)),
                "profile": profile.name,
                "mode": "honest",
                "seed": seed,
            },
        )
        prep_response.raise_for_status()
        prep = prep_response.json()
        presentation_response = await client.post(
            "/present",
            json={
                "token_id": prep["token_id"],
                "intended_recipient": recipient_count - 1,
            },
        )
        presentation_response.raise_for_status()
        presentation = presentation_response.json()
        route = await client.post(
            "/route",
            json={
                "token_id": prep["token_id"],
                "routing_vector": presentation["routing_vector"],
            },
        )
        route.raise_for_status()
        common = {
            "presentation_id": presentation["presentation_id"],
            "recipient": recipient_count - 1,
        }
        local_samples_ms: list[float] = []
        for delay in injected_round_trip_ms:
            online_samples_ms: list[float] = []
            online_body = dict(common)
            online_body["injected_round_trip_ms"] = delay
            for _ in range(10):
                (await client.post("/verify/local", json=common)).raise_for_status()
                (
                    await client.post("/verify/classical-online", json=online_body)
                ).raise_for_status()
            for repetition in range(repetitions):
                paths = (
                    (
                        ("/verify/local", common, local_samples_ms),
                        ("/verify/classical-online", online_body, online_samples_ms),
                    )
                    if repetition % 2 == 0
                    else (
                        ("/verify/classical-online", online_body, online_samples_ms),
                        ("/verify/local", common, local_samples_ms),
                    )
                )
                for path, body, samples in paths:
                    start = perf_counter_ns()
                    response = await client.post(path, json=body)
                    response.raise_for_status()
                    samples.append((perf_counter_ns() - start) / 1_000_000.0)
            records.append(
                {
                    "path": "classical_online_api",
                    "injected_round_trip_ms": delay,
                    "recipient_count": recipient_count,
                    "route_width": route_width,
                    "token_size": token_size,
                    "total_quantum_states": route_width * token_size,
                    "repetitions": repetitions,
                    "mean_ms": float(np.mean(online_samples_ms)),
                    "median_ms": percentile(online_samples_ms, 0.5),
                    "p95_ms": percentile(online_samples_ms, 0.95),
                    "throughput_per_second": 1000.0 / float(np.mean(online_samples_ms)),
                }
            )
        records.insert(
            0,
            {
                "path": "local_qcurrency_api",
                "injected_round_trip_ms": 0,
                "recipient_count": recipient_count,
                "route_width": route_width,
                "token_size": token_size,
                "total_quantum_states": route_width * token_size,
                "repetitions": len(local_samples_ms),
                "mean_ms": float(np.mean(local_samples_ms)),
                "median_ms": percentile(local_samples_ms, 0.5),
                "p95_ms": percentile(local_samples_ms, 0.95),
                "throughput_per_second": 1000.0 / float(np.mean(local_samples_ms)),
            },
        )
    return records


def run_api_benchmark(**kwargs) -> list[dict]:
    return asyncio.run(benchmark_api(**kwargs))
