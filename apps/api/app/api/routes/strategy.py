from typing import Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.api.routes.coaching import athlete_or_404
from app.core.config import settings
from app.db.session import get_db
from app.models.entities import Athlete, SeasonStrategy
from app.schemas.coaching import Input
from app.services import knowledge, ai_coach, strategy
from app.services.coaching_context import aware

router = APIRouter(prefix="/v1/strategy", tags=["coaching"])


class Generate(Input):
    share_context: Literal[True]
    remarks: str = Field(default="", max_length=1500)


class Review(Input):
    action: Literal["accept", "reject"]


def view(row, data):
    return {"id": row.id, "state": row.state, "proposal": row.proposal,
            "created": aware(row.created_at), "model": row.model,
            "goals": row.basis["goals"], "needs_review": strategy.stale(row, data)}


def lock(db, uid):
    return db.scalar(select(Athlete).where(Athlete.id == uid).with_for_update())


def rows(db, uid):
    return db.scalars(select(SeasonStrategy).where(
        SeasonStrategy.athlete_id == uid,
        SeasonStrategy.state.in_(["draft", "active"])
    ).order_by(SeasonStrategy.created_at.desc())).all()


@router.get("")
def get_strategy(athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    data = ai_coach.evidence(db, athlete, [])
    base, blockers = strategy.preparation(data)
    return {"enabled": bool(settings.openai_api_key.strip()), "model": settings.openai_model,
            "goals": base["goals"], "blockers": blockers, "context": data,
            "versions": [view(r, data) for r in rows(db, athlete.id)]}


@router.post("")
def generate(payload: Generate, athlete: Athlete = Depends(athlete_or_404),
             db: Session = Depends(get_db)):
    uid = athlete.id
    if settings.openai_api_key.strip():
        knowledge.refresh(db)
    data = ai_coach.evidence(db, athlete, [])
    base, blockers = strategy.preparation(data)
    if blockers:
        raise HTTPException(422, blockers)
    if not settings.openai_api_key.strip():
        raise HTTPException(503, "Coach not configured")
    prior = rows(db, uid)
    previous = [(r.id, r.state) for r in prior]
    previous_draft = next((r.proposal for r in prior if r.state == "draft"), None)
    request = {
        "start": data["today"], "end": base["goals"][-1]["day"],
        "goals": [dict(g, index=i) for i, g in enumerate(base["goals"])],
        "previous_draft": previous_draft, "remarks": payload.remarks,
    }
    db.rollback()
    try:
        result = ai_coach.structured(data, request, strategy.INSTRUCTIONS,
                                     strategy.Strategy, "season_strategy", 6500)
        plan = strategy.validate(result, data, base["goals"])
    except httpx.TimeoutException:
        raise HTTPException(504, "Coach timeout") from None
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise HTTPException(502, "Strategy unavailable or invalid") from None
    athlete = lock(db, uid)
    current = ai_coach.evidence(db, athlete, [])
    if (strategy.basis(current) != base or current["today"] != data["today"]
            or current.get("performance_tests") != data.get("performance_tests")
            or [(r.id, r.state) for r in rows(db, uid)] != previous):
        raise HTTPException(409, "Inputs changed")
    db.execute(update(SeasonStrategy).where(
        SeasonStrategy.athlete_id == uid, SeasonStrategy.state == "draft"
    ).values(state="archived"))
    row = SeasonStrategy(athlete_id=uid, state="draft", basis=base,
                         proposal=plan, model=settings.openai_model)
    db.add(row)
    db.commit()
    return view(row, data)


@router.patch("/{version_id}")
def review(version_id: UUID, payload: Review, athlete: Athlete = Depends(athlete_or_404),
           db: Session = Depends(get_db)):
    uid = athlete.id
    lock(db, uid)
    row = db.scalar(select(SeasonStrategy).where(
        SeasonStrategy.id == version_id, SeasonStrategy.athlete_id == uid))
    if not row:
        raise HTTPException(404, "Unknown strategy")
    if row.state != "draft":
        raise HTTPException(409, "Already reviewed")
    data = ai_coach.evidence(db, athlete, [])
    if payload.action == "accept":
        if strategy.stale(row, data):
            raise HTTPException(409, "Refresh strategy")
        db.execute(update(SeasonStrategy).where(
            SeasonStrategy.athlete_id == uid, SeasonStrategy.state == "active"
        ).values(state="archived"))
        row.state = "active"
    else:
        row.state = "rejected"
    db.commit()
    return view(row, data)
