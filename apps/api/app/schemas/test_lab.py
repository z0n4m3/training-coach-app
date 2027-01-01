"""Inputs for the explicitly confirmed cycling test workflow."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from app.schemas.coaching import Input

Seconds = Annotated[int, Field(ge=0, le=604800, strict=True)]
Watts = Annotated[float, Field(ge=1, le=3000)]
Work = Annotated[float, Field(gt=0, le=100000)]


class Observation(Input):
    power_source_id: UUID
    mode: Literal["manual", "streams"] = "manual"
    power20_w: Watts | None = None
    power5_w: Watts | None = None
    preload_kj: Work | None = None
    preload_s: Seconds | None = None
    recovery_s: Seconds | None = None
    work_before20_kj: Work | None = None
    source_activity_id: UUID | None = None
    preload_start_s: Seconds | None = None
    five_start_s: Seconds | None = None
    twenty_start_s: Seconds | None = None

    @model_validator(mode="after")
    def mode_fields(self):
        manual = (self.power20_w, self.power5_w, self.preload_kj, self.preload_s,
                  self.recovery_s, self.work_before20_kj)
        offsets = (self.source_activity_id, self.preload_start_s, self.five_start_s, self.twenty_start_s)
        if self.mode == "manual" and any(v is not None for v in offsets):
            raise ValueError("Manual result cannot specify stream offsets")
        if self.mode == "streams" and (any(v is not None for v in manual)
                                       or self.source_activity_id is None or self.twenty_start_s is None):
            raise ValueError("Stream result requires explicit recording and offsets, not manual powers")
        return self


class Capture(Input):
    athlete_id: UUID
    protocol: Literal["ftp20-v1", "udt26-v1"]
    environment: Literal["indoor", "outdoor"]
    discipline: Literal["road", "gravel", "mtb"]
    tested_at: datetime | None = None
    canonical_session_id: UUID | None = None
    training_setup_id: UUID | None = None
    body_mass_kg: float | None = Field(default=None, ge=25, le=300)
    # This is an athlete attestation, not automatic detection of effort or safety.
    source_confirmed: Literal[True]
    protocol_completed: bool = False
    comparable_conditions: bool = False
    heat: bool = False
    notes: str | None = Field(default=None, max_length=1500)
    observations: list[Observation] = Field(min_length=1, max_length=3)

    @model_validator(mode="after")
    def protocol_fields(self):
        if self.canonical_session_id is None and (not self.tested_at or self.tested_at.utcoffset() is None):
            raise ValueError("Manual test date must include timezone")
        if self.tested_at and self.tested_at.utcoffset() is None:
            raise ValueError("Test timestamp must include timezone")
        if self.canonical_session_id and self.tested_at is not None:
            raise ValueError("Linked test uses recorded session timestamp")
        if len({o.power_source_id for o in self.observations}) != len(self.observations):
            raise ValueError("Duplicate power source")
        streams = [o.source_activity_id for o in self.observations if o.mode == "streams"]
        if len(set(streams)) != len(streams):
            raise ValueError("One recording cannot be assigned to different power sources")
        if self.protocol == "udt26-v1" and self.body_mass_kg is None:
            raise ValueError("UDT-26 requires body mass on test day")
        for o in self.observations:
            if o.mode == "streams" and not self.canonical_session_id:
                raise ValueError("Stream observation requires a canonical session")
            if o.mode == "manual" and o.power20_w is None:
                raise ValueError("20 minute mean power is required")
            extras = (o.power5_w, o.preload_kj, o.preload_s, o.recovery_s,
                      o.work_before20_kj, o.preload_start_s, o.five_start_s)
            if self.protocol == "ftp20-v1" and any(v is not None for v in extras):
                raise ValueError("FTP20 does not include UDT preload")
            if self.protocol == "udt26-v1":
                if o.mode == "manual" and (
                    o.power5_w is None or o.preload_kj is None or not o.preload_s
                    or o.recovery_s is None or o.recovery_s <= 0
                ):
                    raise ValueError("UDT-26 requires actual work, duration, 5 minute power and recovery")
                if o.mode == "streams" and (
                    o.preload_start_s is None or o.five_start_s is None
                    or not o.preload_start_s < o.five_start_s
                    or o.twenty_start_s <= o.five_start_s + 300
                ):
                    raise ValueError("UDT-26 phases must be ordered and non-overlapping")
        return self


class RequestFtp(Input):
    athlete_id: UUID
    test_id: UUID
    power_source_id: UUID


class DecideFtp(Input):
    athlete_id: UUID
    action: Literal["approve", "reject"]
    confirmed: Literal[True]


class VoidTest(Input):
    athlete_id: UUID
    reason: str = Field(min_length=1, max_length=1000)
    confirmed: Literal[True]
