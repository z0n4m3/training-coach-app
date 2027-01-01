from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator, model_validator

from app.domain.cadence import (
    MAX_VALID_RPM,
    analyze_cadence_segment,
    normalize_cadence_target,
)

router = APIRouter(prefix="/v1/cadence", tags=["cadence"])

Sample = Annotated[float, Field(strict=True, ge=0, le=MAX_VALID_RPM)]


class CadenceSegment(BaseModel):
    start_s: int = Field(strict=True, ge=0)
    end_s: int = Field(strict=True, gt=0)
    cadence_rpm: list[Sample | None]
    target: dict | None = None

    @field_validator("target")
    @classmethod
    def validate_target(cls, value):
        return normalize_cadence_target(value) if value is not None else None

    @model_validator(mode="after")
    def validate_window(self):
        if self.end_s <= self.start_s:
            raise ValueError("end_s must be greater than start_s")
        return self


class CadenceResult(BaseModel):
    status: Literal["not_applicable", "no_data", "partial", "complete"]
    duration_s: int
    observed_s: int
    missing_s: int
    coverage_ratio: float
    in_range_s: int | None
    in_range_ratio: float | None


@router.post("/analyze", response_model=CadenceResult)
def analyze(payload: CadenceSegment):
    """Use one sample per elapsed second, with null for missing readings."""
    return analyze_cadence_segment(**payload.model_dump())
