from datetime import datetime, time, timedelta
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.routes.calendar import CalendarEntry
from app.api.routes.coaching import athlete_or_404
from app.api.routes.strategy import lock
from app.core.config import settings
from app.db.session import get_db
from app.models.entities import Athlete, WeeklyPlan
from app.schemas.coaching import Input
from app.services import knowledge, ai_coach, weekly_plan as planner
from app.services.calendar_service import planning_week
from app.services.plan_service import PlanService
from app.services.strategy import parse_day

router = APIRouter(prefix="/v1/weekly-plan", tags=["coaching"])


class Generate(Input):
    share_context: Literal[True]
    remarks: str = Field(default="", max_length=1500)
    heat_ready: bool = False


class Review(Input):
    action: Literal["accept", "reject"]


def view(row, fingerprint):
    return {"id": row.id, "state": row.state, "proposal": row.proposal,
            "model": row.model, "week": row.week_start,
            "needs_review": row.state == "draft" and row.fingerprint != fingerprint}


def rows(db, uid, start):
    return db.scalars(select(WeeklyPlan).where(
        WeeklyPlan.athlete_id == uid, WeeklyPlan.week_start == start,
        WeeklyPlan.state.in_(["draft", "accepted"])
    ).order_by(WeeklyPlan.created_at.desc(), WeeklyPlan.id)).all()


def load(db, athlete, offset):
    data = ai_coach.evidence(db, athlete, [])
    start = planner.monday(parse_day(data["today"])) + timedelta(days=7 * offset)
    req, blockers, fingerprint = planner.prepare(db, athlete.id, data, start)
    return data, start, req, blockers, fingerprint


@router.get("")
def get_plan(week: int = Query(1, ge=0, le=1),
             athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    data, start, req, blockers, fingerprint = load(db, athlete, week)
    versions = rows(db, athlete.id, start)
    draft = next((r for r in versions if r.state == "draft"), None)
    accepted = next((r for r in versions if r.state == "accepted"), None)
    return {"enabled": bool(settings.openai_api_key.strip()), "model": settings.openai_model,
            "week": start, "days": req["days"], "references": req["references"],
            "blockers": blockers, "context": data, "draft": view(draft, fingerprint) if draft else None,
            "accepted": view(accepted, fingerprint) if accepted else None}


@router.post("")
def generate(payload: Generate, week: int = Query(1, ge=0, le=1),
             athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    uid = athlete.id
    if settings.openai_api_key.strip():
        knowledge.refresh(db)
    data, start, req, blockers, fingerprint = load(db, athlete, week)
    if blockers:
        raise HTTPException(422, blockers)
    if not settings.openai_api_key.strip():
        raise HTTPException(503, "Coach not configured")
    prior = rows(db, uid, start)
    versions = [(r.id, r.state) for r in prior]
    previous = next((r.proposal for r in prior if r.state == "draft"), None)
    request = {**req, "previous_draft": previous, "remarks": payload.remarks, "heat_ready":payload.heat_ready}
    db.rollback()
    try:
        proposal = ai_coach.structured(data, request, planner.INSTRUCTIONS,
                                       planner.Proposal, "weekly_plan", 6500)
        plan = planner.validate(proposal, req, data["knowledge"],payload.heat_ready)
    except httpx.TimeoutException:
        raise HTTPException(504, "Coach timeout") from None
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise HTTPException(502, "Plan unavailable or invalid") from None
    athlete = lock(db, uid)
    _, now_start, _, current_blockers, current = load(db, athlete, week)
    if (now_start != start or current != fingerprint or current_blockers
            or [(r.id, r.state) for r in rows(db, uid, start)] != versions):
        raise HTTPException(409, "Inputs changed")
    db.execute(update(WeeklyPlan).where(WeeklyPlan.athlete_id == uid,
                                       WeeklyPlan.week_start == start,
                                       WeeklyPlan.state == "draft").values(state="archived"))
    row = WeeklyPlan(athlete_id=uid, week_start=start, state="draft", fingerprint=fingerprint,
                     proposal=plan, model=settings.openai_model)
    db.add(row)
    db.commit()
    return view(row, fingerprint)


def heat_notes(structure):
    h = structure.get("heat")
    return (f"HEAT · {h['minutes']} min w ramach jednostki. Cel: {h['purpose']}. "
            f"Monitoring: {h['monitoring']}. {h['safety']}") if h else ""


@router.patch("/{version_id}")
def review(version_id: UUID, payload: Review, athlete: Athlete = Depends(athlete_or_404),
           db: Session = Depends(get_db)):
    uid = athlete.id
    lock(db, uid)
    row = db.scalar(select(WeeklyPlan).where(WeeklyPlan.athlete_id == uid,
                                           WeeklyPlan.id == version_id))
    if not row:
        raise HTTPException(404, "Unknown plan")
    if row.state != "draft":
        raise HTTPException(409, "Already reviewed")
    if payload.action == "reject":
        row.state = "rejected"
        db.commit()
        return view(row, row.fingerprint)
    data = ai_coach.evidence(db, athlete, [])
    try:
        req, blockers, fingerprint = planner.prepare(db, uid, data, row.week_start)
    except ValueError:
        raise HTTPException(409, "Week expired") from None
    if fingerprint != row.fingerprint or blockers:
        raise HTTPException(409, "Inputs changed")
    # Important: one transaction for every entry and the approval record.
    zone = ZoneInfo(data["timezone"])
    try:
        for day in row.proposal["days"]:
            d = parse_day(day["day"])
            for i, w in enumerate(day["sessions"]):
                # Noon is a storage convention; the UI hides it for flexible sessions.
                at = datetime.combine(d, time(12, i), zone)
                structure = {**w["workout_structure"], "weekly_plan_id": str(row.id)}
                notes = "\n".join(filter(None, [
                    {"indoor": "Indoor", "outdoor": "Outdoor"}.get(w["environment"]),
                    "Cel: " + w["objective"], w["notes"], ("Pierwotna propozycja: " + w["reference_text"]) if w["reference_text"] else "",
                    "Ocena: " + w["checkpoint"], "Korekta: " + w["adjustment"],
                    heat_notes(structure),
                ]))
                entry = CalendarEntry(planned_start_at=at, name=w["name"], sport=w["sport"],
                                      priority=w["priority"], planned_duration_s=w["planned_duration_s"],
                                      notes=notes, targets=w["targets"], workout_structure=structure)
                week = planning_week(db, uid, d)
                PlanService(db).create_planned_session(week.id, uid, entry, commit=False)
        row.state = "accepted"
        db.commit()
    except (ValueError, IntegrityError, LookupError):
        db.rollback()
        raise HTTPException(409, "Calendar changed or incompatible week") from None
    return view(row, fingerprint)
