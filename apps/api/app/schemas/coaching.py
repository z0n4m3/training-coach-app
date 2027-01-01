from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Aim(Input):
    name: str = Field(min_length=1, max_length=160)
    target: str = Field(max_length=400)
    day: date | None = None
    priority: Literal["A", "B", "C"]


class Note(Input):
    text: str = Field(min_length=1, max_length=1000)
    category: Literal["constraint", "preference", "observation"]
    since: date
    until: date | None = None

    @model_validator(mode="after")
    def ordered(self):
        if self.until and self.until < self.since:
            raise ValueError("Invalid note dates")
        return self


Minutes = Annotated[int, Field(strict=True, ge=0, le=1440)]


class PowerReference(Input):
    device: str = Field(min_length=1, max_length=200)
    discipline: Literal["road", "gravel", "mtb"] | None = None


class Preferences(Input):
    years: int | None = Field(default=None, ge=0, le=110, strict=True)
    weight_kg: float | None = Field(default=None, gt=0, le=500, strict=True)
    aims: list[Aim] = Field(default_factory=list, max_length=30)
    minutes: list[Minutes | None] = Field(
        default_factory=lambda: [None] * 7, min_length=7, max_length=7
    )
    notes: list[Note] = Field(default_factory=list, max_length=200)
    power_references: dict[Literal["indoor", "outdoor"], PowerReference] = Field(default_factory=dict)


class ProfileWrite(Input):
    revision: int = Field(ge=0, strict=True)
    preferences: Preferences
