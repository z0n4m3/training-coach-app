from datetime import timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.plan import PlannedSessionCreate
from app.services.calendar_service import calendar_data, planning_week
from app.services.plan_service import PlanService

router = APIRouter(prefix="/v1/calendar", tags=["plans"])


@router.get("")
def get_calendar(athlete_id: UUID, start: AwareDatetime, end: AwareDatetime,
                 db: Session = Depends(get_db)):
    start = start.astimezone(timezone.utc)
    end = end.astimezone(timezone.utc)
    if not timedelta() < end - start <= timedelta(days=8):
        raise HTTPException(422, "Invalid calendar window")
    try:
        return calendar_data(db, athlete_id, start, end)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


class CalendarEntry(PlannedSessionCreate):
    planned_start_at: AwareDatetime

    @model_validator(mode="after")
    def check_editor(self):
        from math import isfinite
        if not self.name.strip():
            raise ValueError("Empty name")
        structure = self.workout_structure
        if structure.get("editor") != "coach-v3":
            return self
        if not self.planned_duration_s or not isfinite(self.planned_duration_s):
            raise ValueError("Missing duration")
        steps = structure.get("steps", [])
        if not isinstance(steps, list) or len(steps) > 250:
            raise ValueError("Invalid steps")
        total = 0
        for step in steps:
            if not isinstance(step, dict) or type(step.get("duration_s")) is not int or step["duration_s"] <= 0:
                raise ValueError("Invalid step duration")
            total += step["duration_s"]
        if (steps or structure.get("type") == "intervals") and total != self.planned_duration_s:
            raise ValueError("Workout duration mismatch")
        for targets in [self.targets] + [step.get("targets", {}) for step in steps]:
            if not isinstance(targets, dict):
                raise ValueError("Invalid targets")
            for key in ("power", "hr", "rpe"):
                if key not in targets:
                    continue
                bounds = targets[key]
                if not isinstance(bounds, dict):
                    raise ValueError("Invalid target")
                lo, hi = bounds.get("min"), bounds.get("max")
                if not all(type(v) in (float, int) and isfinite(v) for v in (lo, hi)):
                    raise ValueError("Invalid number")
                if not 0 <= lo <= hi or (hi > 10 if key == "rpe" else hi <= 0):
                    raise ValueError("Invalid bounds")
        heat=structure.get("heat")
        if heat:
            if (not isinstance(heat,dict) or self.sport!="cycling" or structure.get("type")!="steady"
                or steps or self.priority=="KEY" or type(heat.get("minutes")) is not int
                or not 1<=heat["minutes"]<=min(60,self.planned_duration_s/60)
                or not self.targets.get("rpe") or self.targets["rpe"]["max"]>4
                or self.targets.get("power",{}).get("max",0)>75
                or self.targets.get("hr",{}).get("max",0)>90 or "cadence" in self.targets):
                raise ValueError("Invalid heat session")
        return self


@router.post("", status_code=201)
def add_entry(athlete_id: UUID, payload: CalendarEntry, db: Session = Depends(get_db)):
    try:
        week = planning_week(db, athlete_id, payload.planned_start_at.date())
        return PlanService(db).create_planned_session(week.id, athlete_id, payload)
    except LookupError as exc:
        db.rollback()
        raise HTTPException(404, str(exc)) from exc
    except (ValueError, IntegrityError) as exc:
        db.rollback()
        raise HTTPException(409, "Check training week and macrocycle") from exc


def editable(db, athlete_id, entry_id):
    from app.models.entities import Athlete, PlannedSession, SessionMatch
    from sqlalchemy import select

    db.scalar(select(Athlete).where(Athlete.id == athlete_id).with_for_update())
    plan = db.scalar(select(PlannedSession).where(
        PlannedSession.id == entry_id, PlannedSession.athlete_id == athlete_id
    ).with_for_update())
    if not plan:
        raise HTTPException(404, "Unknown plan")
    if (plan.status != "planned" or plan.intervals_event_id or
            db.scalar(select(SessionMatch.id).where(SessionMatch.planned_session_id == entry_id))):
        raise HTTPException(409, "Linked or completed plan")
    return plan


@router.delete("/{entry_id}")
def remove_entry(entry_id: UUID, athlete_id: UUID, db: Session = Depends(get_db)):
    plan = editable(db, athlete_id, entry_id)
    db.delete(plan)
    db.commit()
    return {"deleted": entry_id}


@router.put("/{entry_id}")
def change_entry(entry_id: UUID, athlete_id: UUID, payload: CalendarEntry,
                 db: Session = Depends(get_db)):
    plan = editable(db, athlete_id, entry_id)
    if plan.training_setup_id and payload.sport != plan.sport:
        raise HTTPException(409, "Cannot change sport with assigned setup")
    try:
        week = planning_week(db, athlete_id, payload.planned_start_at.date())
        plan.training_week_id = week.id
        plan.planned_start_at = payload.planned_start_at.astimezone(timezone.utc)
        for key in ("name", "sport", "priority", "planned_duration_s",
                    "notes", "targets", "workout_structure"):
            setattr(plan, key, getattr(payload, key))
        db.commit()
        db.refresh(plan)
        return PlanService._planned_session(plan)
    except (ValueError, IntegrityError) as exc:
        db.rollback()
        raise HTTPException(409, "Check training week and macrocycle") from exc


@router.patch("/{entry_id}")
def declare_result(entry_id: UUID, athlete_id: UUID, outcome: str,
                   db: Session = Depends(get_db)):
    """Athlete declaration only. A later sync can still find the actual ride."""
    from datetime import datetime
    from app.services.calendar_service import utc

    plan = editable(db, athlete_id, entry_id)
    if outcome not in ("skipped", "replacement", "unknown"):
        raise HTTPException(422, "Unknown outcome")
    if utc(plan.planned_start_at).date() > datetime.now(timezone.utc).date():
        raise HTTPException(409, "Future plan")
    plan.workout_structure = {**(plan.workout_structure or {}), "outcome": outcome}
    db.commit()
    db.refresh(plan)
    return PlanService._planned_session(plan)
