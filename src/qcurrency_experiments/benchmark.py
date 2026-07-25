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
from .qt1 import derive_minimum_check_count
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
) -> list[dict]:
    service = ExperimentService({profile.name: profile})
    records: list[dict] = []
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
                routing_bit=presented.routing_bit,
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
                "token_size": token_size,
                "repetitions": repetitions,
                "mean_ms": mean_us / 1000.0,
                "median_ms": percentile(samples_us, 0.5) / 1000.0,
                "p95_ms": percentile(samples_us, 0.95) / 1000.0,
                "throughput_per_second": 1_000_000.0 / mean_us,
            }
        )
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
) -> list[dict]:
    app = create_app({profile.name: profile})
    transport = httpx.ASGITransport(app=app)
    records: list[dict] = []
    minimum_check_count = derive_minimum_check_count(
        token_size,
        gamma_detection,
        maximum_check_shortfall_probability,
    )
    async with httpx.AsyncClient(transport=transport, base_url="http://experiment") as client:
        prep = (
            await client.post(
                "/prepare",
                json={
                    "token_size": token_size,
                    "detection_probability": detection_probability,
                    "gamma_detection": gamma_detection,
                    "gamma_error": gamma_error,
                    "minimum_check_count": minimum_check_count,
                    "profile": profile.name,
                    "mode": "honest",
                    "seed": seed,
                },
            )
        ).json()
        presentation = (
            await client.post(
                "/present",
                json={
                    "token_id": prep["token_id"],
                    "intended_recipient": 0,
                },
            )
        ).json()
        route = await client.post(
            "/route",
            json={
                "token_id": prep["token_id"],
                "routing_bit": presentation["routing_bit"],
            },
        )
        route.raise_for_status()
        common = {
            "presentation_id": presentation["presentation_id"],
            "recipient": 0,
        }
        local_samples_ms: list[float] = []
        for delay in injected_round_trip_ms:
            online_samples_ms: list[float] = []
            online_body = dict(common)
            online_body["injected_round_trip_ms"] = delay
            for _ in range(10):
                (await client.post("/verify/local", json=common)).raise_for_status()
                (await client.post("/verify/classical-online", json=online_body)).raise_for_status()
            for repetition in range(repetitions):
                paths = (
                    (("/verify/local", common, local_samples_ms), ("/verify/classical-online", online_body, online_samples_ms))
                    if repetition % 2 == 0
                    else (("/verify/classical-online", online_body, online_samples_ms), ("/verify/local", common, local_samples_ms))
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
                    "token_size": token_size,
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
                "token_size": token_size,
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
