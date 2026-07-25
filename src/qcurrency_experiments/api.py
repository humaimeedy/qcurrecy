from __future__ import annotations

from dataclasses import asdict
import asyncio
import secrets
from time import perf_counter_ns
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, field_validator
import numpy as np

from .aer_calibration import CalibrationProfile
from .qt1 import (
    PreparedPresentation,
    Presentation,
    prepare_presentation,
    routing_commitment,
    verify,
)


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PrepareRequest(StrictRequest):
    token_size: int = Field(ge=1, le=1_000_000)
    detection_probability: float = Field(ge=0.0, le=1.0)
    gamma_detection: float = Field(ge=0.0, le=1.0)
    gamma_error: float = Field(ge=0.0, le=1.0)
    minimum_check_count: int = Field(ge=1, le=1_000_000)
    eligible_recipients: list[int] = Field(default_factory=lambda: [0, 1], min_length=1)
    profile: str = "moderate"
    mode: Literal["honest", "breidbart", "random"] = "honest"
    seed: int | None = None

    @field_validator("eligible_recipients")
    @classmethod
    def validate_eligible_recipients(cls, recipients: list[int]) -> list[int]:
        if any(recipient not in (0, 1) for recipient in recipients):
            raise ValueError("eligible_recipients may contain only 0 and 1")
        if len(set(recipients)) != len(recipients):
            raise ValueError("eligible_recipients must be unique")
        return recipients

    @field_validator("minimum_check_count")
    @classmethod
    def validate_minimum_check_count(cls, value: int, info) -> int:
        token_size = info.data.get("token_size")
        if token_size is not None and value > token_size:
            raise ValueError("minimum_check_count must not exceed token_size")
        return value


class PrepareResponse(BaseModel):
    token_id: str
    preparation_commitment: str
    token_size: int
    gamma_detection: float
    gamma_error: float
    minimum_check_count: int
    eligible_recipients: list[int]


class PresentRequest(StrictRequest):
    token_id: str
    intended_recipient: int = Field(ge=0, le=1)


class PresentResponse(BaseModel):
    presentation_id: str
    recipient: int
    preparation_commitment: str
    routing_bit: int
    evidence_hash: str


class RouteRequest(StrictRequest):
    token_id: str
    routing_bit: int = Field(ge=0, le=1)


class RouteResponse(BaseModel):
    token_id: str
    routing_bit: int
    routing_commitment: str


class VerifyRequest(StrictRequest):
    presentation_id: str
    recipient: int = Field(ge=0, le=1)


class ClassicalCheckRequest(VerifyRequest):
    injected_round_trip_ms: float = Field(ge=0.0, le=10_000.0)


class VerificationResponse(BaseModel):
    recipient: int
    detected_count: int
    check_count: int
    minimum_check_count: int
    error_count: int
    error_rate: float
    detection_pass: bool
    check_set_pass: bool
    accepted: bool
    verification_microseconds: float
    preparation_commitment: str
    routing_commitment: str
    evidence_hash: str


class RoutingConflictError(ValueError):
    """Raised when a token already has an accepted Stage-II route."""


class PresentationConflictError(ValueError):
    """Raised when the wallet already fixed its one presentation candidate."""


class QPSRoutingRegistry:
    """Issuer-side view of QT1 Stage II.

    The registry receives only the token identifier, the Stage-I commitment,
    and the blind routing bit c.  It never receives or stores the selected
    recipient b, the holder's selection secret z, or recipient evidence.
    """

    def __init__(self) -> None:
        self.records: dict[str, dict[str, str | int | None]] = {}

    def register(self, token_id: str, preparation_hash: str) -> None:
        self.records[token_id] = {
            "preparation_commitment": preparation_hash,
            "routing_bit": None,
            "routing_commitment": None,
        }

    def accept(self, token_id: str, routing_bit: int) -> RouteResponse:
        record = self.records.get(token_id)
        if record is None:
            raise KeyError(token_id)
        if record["routing_bit"] is not None:
            raise RoutingConflictError(
                "QPS already accepted a one-time routing instruction for this token"
            )
        preparation_hash = str(record["preparation_commitment"])
        route_hash = routing_commitment(
            token_id,
            preparation_hash,
            routing_bit,
        )
        record["routing_bit"] = routing_bit
        record["routing_commitment"] = route_hash
        return RouteResponse(
            token_id=token_id,
            routing_bit=routing_bit,
            routing_commitment=route_hash,
        )

    def accepted(self, token_id: str) -> dict[str, str | int | None]:
        record = self.records.get(token_id)
        if record is None:
            raise KeyError(token_id)
        return record


class ExperimentService:
    def __init__(self, profiles: dict[str, CalibrationProfile]):
        self.profiles = profiles
        self.qps = QPSRoutingRegistry()
        self.tokens: dict[str, dict] = {}
        self.holder_tokens: dict[str, PreparedPresentation] = {}
        self.presentation_by_token: dict[str, str] = {}
        self.presentations: dict[str, dict] = {}

    def prepare(self, request: PrepareRequest) -> PrepareResponse:
        if request.profile not in self.profiles:
            raise KeyError(request.profile)
        token_id = "0x" + secrets.token_hex(32)
        seed = request.seed if request.seed is not None else secrets.randbits(63)
        rng = np.random.default_rng(seed)
        prepared = prepare_presentation(
            request.token_size,
            request.detection_probability,
            self.profiles[request.profile],
            rng,
            request.mode,
        )
        commitment = prepared.preparation_commitment()
        self.tokens[token_id] = {
            "request": request,
            "commitment": commitment,
        }
        self.holder_tokens[token_id] = prepared
        self.qps.register(token_id, commitment)
        return PrepareResponse(
            token_id=token_id,
            preparation_commitment=commitment,
            token_size=request.token_size,
            gamma_detection=request.gamma_detection,
            gamma_error=request.gamma_error,
            minimum_check_count=request.minimum_check_count,
            eligible_recipients=request.eligible_recipients,
        )

    def present(self, request: PresentRequest) -> PresentResponse:
        token = self.tokens.get(request.token_id)
        if token is None:
            raise KeyError(request.token_id)
        prep_request: PrepareRequest = token["request"]
        if request.intended_recipient not in prep_request.eligible_recipients:
            raise ValueError("intended recipient is not eligible for this token")
        if request.token_id in self.presentation_by_token:
            raise PresentationConflictError(
                "holder wallet already fixed a one-time presentation candidate"
            )
        prepared = self.holder_tokens[request.token_id]
        presentation = prepared.route(request.intended_recipient)
        presentation_id = "0x" + secrets.token_hex(32)
        evidence_hash = presentation.evidence_hash(request.intended_recipient)
        self.presentations[presentation_id] = {
            "token_id": request.token_id,
            "recipient": request.intended_recipient,
            "presentation": presentation,
        }
        self.presentation_by_token[request.token_id] = presentation_id
        return PresentResponse(
            presentation_id=presentation_id,
            recipient=request.intended_recipient,
            preparation_commitment=token["commitment"],
            routing_bit=presentation.routing_bit,
            evidence_hash=evidence_hash,
        )

    def route(self, request: RouteRequest) -> RouteResponse:
        return self.qps.accept(request.token_id, request.routing_bit)

    def verify(self, request: VerifyRequest) -> VerificationResponse:
        presentation_record = self.presentations.get(request.presentation_id)
        if presentation_record is None:
            raise KeyError(request.presentation_id)
        presentation: Presentation = presentation_record["presentation"]
        token = self.tokens[presentation_record["token_id"]]
        prep_request: PrepareRequest = token["request"]
        if request.recipient not in prep_request.eligible_recipients:
            raise ValueError("recipient is not eligible for this token")
        if request.recipient != presentation_record["recipient"]:
            raise ValueError("recipient does not match the wallet presentation")
        if presentation.preparation_commitment() != token["commitment"]:
            raise ValueError("presentation does not match the preparation commitment")
        route_record = self.qps.accepted(presentation_record["token_id"])
        if route_record["routing_bit"] is None:
            raise ValueError("QPS has not accepted the Stage-II routing instruction")
        if presentation.routing_bit != route_record["routing_bit"]:
            raise ValueError("presentation does not match the blind QPS route")
        route_hash = str(route_record["routing_commitment"])
        start = perf_counter_ns()
        result = verify(
            presentation,
            request.recipient,
            prep_request.gamma_detection,
            prep_request.gamma_error,
            prep_request.minimum_check_count,
        )
        elapsed_us = (perf_counter_ns() - start) / 1000.0
        return VerificationResponse(
            **asdict(result),
            verification_microseconds=elapsed_us,
            preparation_commitment=token["commitment"],
            routing_commitment=route_hash,
            evidence_hash=presentation.evidence_hash(request.recipient),
        )


def create_app(profiles: dict[str, CalibrationProfile]) -> FastAPI:
    app = FastAPI(title="Q-Currency QT1 Experiment API", version="0.2.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:3000",
            "http://127.0.0.1:3000",
        ],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type"],
    )
    service = ExperimentService(profiles)
    app.state.service = service

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/prepare", response_model=PrepareResponse)
    async def prepare(request: PrepareRequest) -> PrepareResponse:
        try:
            return service.prepare(request)
        except KeyError as error:
            raise HTTPException(status_code=422, detail=f"unknown profile: {error.args[0]}") from error

    @app.post("/present", response_model=PresentResponse)
    async def present(request: PresentRequest) -> PresentResponse:
        try:
            return service.present(request)
        except KeyError as error:
            raise HTTPException(status_code=404, detail="unknown token") from error
        except PresentationConflictError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    @app.post("/route", response_model=RouteResponse)
    async def route(request: RouteRequest) -> RouteResponse:
        try:
            return service.route(request)
        except KeyError as error:
            raise HTTPException(status_code=404, detail="unknown token") from error
        except RoutingConflictError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    @app.post("/verify/local", response_model=VerificationResponse)
    async def verify_local(request: VerifyRequest) -> VerificationResponse:
        try:
            return service.verify(request)
        except KeyError as error:
            raise HTTPException(status_code=404, detail="unknown presentation") from error
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    @app.post("/verify/classical-online", response_model=VerificationResponse)
    async def verify_classical_online(request: ClassicalCheckRequest) -> VerificationResponse:
        await asyncio.sleep(request.injected_round_trip_ms / 1000.0)
        try:
            return service.verify(
                VerifyRequest(
                    presentation_id=request.presentation_id,
                    recipient=request.recipient,
                )
            )
        except KeyError as error:
            raise HTTPException(status_code=404, detail="unknown presentation") from error
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return app
