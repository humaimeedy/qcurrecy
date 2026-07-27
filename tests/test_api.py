from __future__ import annotations

import asyncio
from dataclasses import replace

import httpx
import numpy as np

from qcurrency_experiments.aer_calibration import calibrate_profile
from qcurrency_experiments.api import create_app


def _prepare_body(profile: str, recipient_count: int = 5) -> dict:
    return {
        "token_size": 1024,
        "detection_probability": 1.0,
        "gamma_detection": 0.9,
        "gamma_error": 0.01,
        "minimum_check_count": 400,
        "eligible_recipients": list(range(recipient_count)),
        "profile": profile,
        "mode": "honest",
        "seed": 41,
    }


def test_five_recipient_end_to_end_api() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-test", 4096, 0.0, 0.0, 37)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            health = await client.get(
                "/health",
                headers={"Origin": "http://localhost:3000"},
            )
            assert health.status_code == 200
            assert health.headers["access-control-allow-origin"] == "http://localhost:3000"
            assert health.json()["default_recipient_count"] == 2
            assert health.json()["maximum_recipient_count"] == 256

            prep = await client.post("/prepare", json=_prepare_body(profile.name, 5))
            assert prep.status_code == 200
            assert prep.json()["recipient_count"] == 5
            assert prep.json()["route_width"] == 3
            assert prep.json()["total_quantum_states"] == 3072

            present = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 4,
                },
            )
            assert present.status_code == 200
            assert present.json()["route_width"] == 3
            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_vector": present.json()["routing_vector"],
                },
            )
            assert routed.status_code == 200
            checked = await client.post(
                "/verify/local",
                json={
                    "presentation_id": present.json()["presentation_id"],
                    "recipient": 4,
                },
            )
            assert checked.status_code == 200
            assert checked.json()["accepted"] is True
            assert checked.json()["error_pass"] is True
            assert checked.json()["minimum_block_check_count"] >= 400
            assert checked.json()["evidence_hash"] == present.json()["evidence_hash"]
            assert checked.json()["routing_commitment"] == routed.json()["routing_commitment"]

            wrong_endpoint = await client.post(
                "/verify/local",
                json={
                    "presentation_id": present.json()["presentation_id"],
                    "recipient": 3,
                },
            )
            assert wrong_endpoint.status_code == 422
            assert "wallet presentation" in wrong_endpoint.json()["detail"]

    asyncio.run(scenario())


def test_one_time_routing_rejects_a_second_of_seven_recipients() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-route-test", 4096, 0.0, 0.0, 43)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            body = _prepare_body(profile.name, 7)
            body["seed"] = 47
            prep = await client.post("/prepare", json=body)
            prep.raise_for_status()
            first = await client.post(
                "/present",
                json={"token_id": prep.json()["token_id"], "intended_recipient": 6},
            )
            first.raise_for_status()
            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_vector": first.json()["routing_vector"],
                },
            )
            routed.raise_for_status()

            second = await client.post(
                "/present",
                json={"token_id": prep.json()["token_id"], "intended_recipient": 2},
            )
            assert second.status_code == 409
            assert "one-time presentation candidate" in second.json()["detail"]

            second_route = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_vector": first.json()["routing_vector"] ^ 1,
                },
            )
            assert second_route.status_code == 409
            assert "one-time routing instruction" in second_route.json()["detail"]

    asyncio.run(scenario())


def test_prepare_rejects_noncontiguous_or_single_recipient_sets() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-policy-test", 2048, 0.0, 0.0, 49)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            single = _prepare_body(profile.name, 2)
            single["eligible_recipients"] = [0]
            response = await client.post("/prepare", json=single)
            assert response.status_code == 422

            noncontiguous = _prepare_body(profile.name, 3)
            noncontiguous["eligible_recipients"] = [0, 1, 3]
            response = await client.post("/prepare", json=noncontiguous)
            assert response.status_code == 422

    asyncio.run(scenario())


def test_present_rejects_seed_or_mode_regeneration_parameters() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-strict-test", 4096, 0.0, 0.0, 53)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            body = _prepare_body(profile.name, 2)
            body.update(token_size=512, minimum_check_count=180, seed=59)
            prep = await client.post("/prepare", json=body)
            prep.raise_for_status()
            regenerated = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 0,
                    "seed": 999,
                    "mode": "honest",
                },
            )
            assert regenerated.status_code == 422

    asyncio.run(scenario())


def test_verification_rejects_a_tampered_preparation_transcript() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-binding-test", 4096, 0.0, 0.0, 61)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            body = _prepare_body(profile.name, 5)
            body.update(token_size=512, minimum_check_count=180, seed=67)
            prep = await client.post("/prepare", json=body)
            prep.raise_for_status()
            presented = await client.post(
                "/present",
                json={"token_id": prep.json()["token_id"], "intended_recipient": 2},
            )
            presented.raise_for_status()
            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_vector": presented.json()["routing_vector"],
                },
            )
            routed.raise_for_status()

            service = app.state.service
            record = service.presentations[presented.json()["presentation_id"]]
            presentation = record["presentation"]
            record["presentation"] = replace(
                presentation,
                prep_bit=np.bitwise_xor(presentation.prep_bit, 1),
            )
            checked = await client.post(
                "/verify/local",
                json={
                    "presentation_id": presented.json()["presentation_id"],
                    "recipient": 2,
                },
            )
            assert checked.status_code == 422
            assert "preparation commitment" in checked.json()["detail"]

    asyncio.run(scenario())


def test_qps_route_view_is_blind_to_recipient_and_selection_secret() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-privacy-test", 4096, 0.0, 0.0, 71)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            body = _prepare_body(profile.name, 7)
            body.update(token_size=512, minimum_check_count=180, seed=73)
            prep = await client.post("/prepare", json=body)
            prep.raise_for_status()
            presented = await client.post(
                "/present",
                json={"token_id": prep.json()["token_id"], "intended_recipient": 5},
            )
            presented.raise_for_status()

            leaked_route = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_vector": presented.json()["routing_vector"],
                    "intended_recipient": 5,
                },
            )
            assert leaked_route.status_code == 422

            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_vector": presented.json()["routing_vector"],
                },
            )
            routed.raise_for_status()

            qps_view = app.state.service.qps.records[prep.json()["token_id"]]
            assert set(qps_view) == {
                "preparation_commitment",
                "route_width",
                "routing_vector",
                "routing_commitment",
            }
            assert qps_view["routing_vector"] == presented.json()["routing_vector"]
            assert qps_view["routing_commitment"] == routed.json()["routing_commitment"]
            assert "recipient" not in qps_view
            assert "selection_secret" not in qps_view

            checked = await client.post(
                "/verify/local",
                json={
                    "presentation_id": presented.json()["presentation_id"],
                    "recipient": 5,
                },
            )
            checked.raise_for_status()
            assert checked.json()["accepted"] is True

    asyncio.run(scenario())
