from __future__ import annotations

import asyncio
from dataclasses import replace

import httpx
import numpy as np

from qcurrency_experiments.aer_calibration import calibrate_profile
from qcurrency_experiments.api import create_app


def test_end_to_end_api() -> None:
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

            prep = await client.post(
                "/prepare",
                json={
                    "token_size": 1024,
                    "detection_probability": 1.0,
                    "gamma_detection": 0.9,
                    "gamma_error": 0.01,
                    "minimum_check_count": 400,
                    "eligible_recipients": [0],
                    "profile": profile.name,
                    "mode": "honest",
                    "seed": 41,
                },
            )
            assert prep.status_code == 200
            assert prep.json()["minimum_check_count"] == 400
            present = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 0,
                },
            )
            assert present.status_code == 200
            assert (
                present.json()["preparation_commitment"]
                == prep.json()["preparation_commitment"]
            )
            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_bit": present.json()["routing_bit"],
                },
            )
            assert routed.status_code == 200
            checked = await client.post(
                "/verify/local",
                json={
                    "presentation_id": present.json()["presentation_id"],
                    "recipient": 0,
                },
            )
            assert checked.status_code == 200
            assert checked.json()["accepted"] is True
            assert checked.json()["check_set_pass"] is True
            assert checked.json()["minimum_check_count"] == 400
            assert checked.json()["evidence_hash"] == present.json()["evidence_hash"]
            assert (
                checked.json()["routing_commitment"]
                == routed.json()["routing_commitment"]
            )

            ineligible = await client.post(
                "/verify/local",
                json={
                    "presentation_id": present.json()["presentation_id"],
                    "recipient": 1,
                },
            )
            assert ineligible.status_code == 422

    asyncio.run(scenario())


def test_one_time_routing_rejects_a_second_recipient() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-route-test", 4096, 0.0, 0.0, 43)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            prep = await client.post(
                "/prepare",
                json={
                    "token_size": 1024,
                    "detection_probability": 1.0,
                    "gamma_detection": 0.9,
                    "gamma_error": 0.01,
                    "minimum_check_count": 400,
                    "eligible_recipients": [0, 1],
                    "profile": profile.name,
                    "mode": "honest",
                    "seed": 47,
                },
            )
            prep.raise_for_status()
            first = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 0,
                },
            )
            assert first.status_code == 200
            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_bit": first.json()["routing_bit"],
                },
            )
            assert routed.status_code == 200

            second = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 1,
                },
            )
            assert second.status_code == 409
            assert "one-time presentation candidate" in second.json()["detail"]

            second_route = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_bit": 1 - first.json()["routing_bit"],
                },
            )
            assert second_route.status_code == 409
            assert "one-time routing instruction" in second_route.json()["detail"]

            wrong_endpoint = await client.post(
                "/verify/local",
                json={
                    "presentation_id": first.json()["presentation_id"],
                    "recipient": 1,
                },
            )
            assert wrong_endpoint.status_code == 422
            assert "wallet presentation" in wrong_endpoint.json()["detail"]

    asyncio.run(scenario())


def test_present_rejects_seed_or_mode_regeneration_parameters() -> None:
    async def scenario() -> None:
        profile = calibrate_profile("ideal-strict-test", 4096, 0.0, 0.0, 53)
        app = create_app({profile.name: profile})
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            prep = await client.post(
                "/prepare",
                json={
                    "token_size": 512,
                    "detection_probability": 1.0,
                    "gamma_detection": 0.9,
                    "gamma_error": 0.01,
                    "minimum_check_count": 180,
                    "eligible_recipients": [0],
                    "profile": profile.name,
                    "mode": "honest",
                    "seed": 59,
                },
            )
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
            prep = await client.post(
                "/prepare",
                json={
                    "token_size": 512,
                    "detection_probability": 1.0,
                    "gamma_detection": 0.9,
                    "gamma_error": 0.01,
                    "minimum_check_count": 180,
                    "eligible_recipients": [0],
                    "profile": profile.name,
                    "mode": "honest",
                    "seed": 67,
                },
            )
            prep.raise_for_status()
            presented = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 0,
                },
            )
            presented.raise_for_status()
            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_bit": presented.json()["routing_bit"],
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
                    "recipient": 0,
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
            prep = await client.post(
                "/prepare",
                json={
                    "token_size": 512,
                    "detection_probability": 1.0,
                    "gamma_detection": 0.9,
                    "gamma_error": 0.01,
                    "minimum_check_count": 180,
                    "eligible_recipients": [0, 1],
                    "profile": profile.name,
                    "mode": "honest",
                    "seed": 73,
                },
            )
            prep.raise_for_status()
            presented = await client.post(
                "/present",
                json={
                    "token_id": prep.json()["token_id"],
                    "intended_recipient": 1,
                },
            )
            presented.raise_for_status()

            leaked_route = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_bit": presented.json()["routing_bit"],
                    "intended_recipient": 1,
                },
            )
            assert leaked_route.status_code == 422

            routed = await client.post(
                "/route",
                json={
                    "token_id": prep.json()["token_id"],
                    "routing_bit": presented.json()["routing_bit"],
                },
            )
            routed.raise_for_status()

            qps_view = app.state.service.qps.records[prep.json()["token_id"]]
            assert set(qps_view) == {
                "preparation_commitment",
                "routing_bit",
                "routing_commitment",
            }
            assert qps_view["routing_bit"] == presented.json()["routing_bit"]
            assert qps_view["routing_commitment"] == routed.json()["routing_commitment"]
            assert "recipient" not in qps_view
            assert "selection_secret" not in qps_view

            checked = await client.post(
                "/verify/local",
                json={
                    "presentation_id": presented.json()["presentation_id"],
                    "recipient": 1,
                },
            )
            checked.raise_for_status()
            assert checked.json()["accepted"] is True

    asyncio.run(scenario())
