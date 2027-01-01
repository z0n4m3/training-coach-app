from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.routes.coaching import athlete_or_404
from app.core.config import settings
from app.db.session import get_db
from app.models.entities import Athlete, CoachingProfile, CoachTurn
from app.schemas.coaching import Input, Note, Preferences
from app.services import knowledge, ai_coach
from app.services.coaching_context import aware

router = APIRouter(prefix="/v1/chat", tags=["coaching"])


class Ask(Input):
    question: str = Field(min_length=1, max_length=3000)
    share_context: Literal[True]


class Choice(Input):
    action: Literal["accept", "reject"]


def recent(db, uid):
    return list(reversed(db.scalars(select(CoachTurn).where(
        CoachTurn.athlete_id == uid
    ).order_by(CoachTurn.created_at.desc(), CoachTurn.id.desc()).limit(50)).all()))


def view(turn):
    return dict(id=turn.id, question=turn.question, answer=turn.answer,
                proposal=turn.proposal, state=turn.state, model=turn.model,
                created_at=aware(turn.created_at))


@router.get("")
def history(athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    turns = recent(db, athlete.id)
    return {"enabled": bool(settings.openai_api_key.strip()), "model": settings.openai_model,
            "turns": [view(t) for t in turns], "context": ai_coach.evidence(db, athlete, turns)}


@router.post("")
def ask(payload: Ask, athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    if not settings.openai_api_key.strip():
        raise HTTPException(503, "Coach not configured")
    uid = athlete.id
    knowledge.refresh(db)
    data = ai_coach.evidence(db, athlete, recent(db, uid))
    db.rollback()  # release the connection during inference
    try:
        answer, proposal = ai_coach.complete(data, payload.question)
    except httpx.TimeoutException:
        raise HTTPException(504, "Coach timeout") from None
    except httpx.HTTPStatusError as exc:
        code = exc.response.status_code
        raise HTTPException(429 if code == 429 else 502, "Coach unavailable") from None
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "Invalid coach response") from None
    turn = CoachTurn(athlete_id=uid, question=payload.question, answer=answer,
                     model=settings.openai_model, proposal=proposal,
                     state="pending" if proposal else "none")
    db.add(turn)
    db.commit()
    return view(turn)


@router.patch("/{turn_id}")
def decide(turn_id: UUID, payload: Choice, athlete: Athlete = Depends(athlete_or_404),
           db: Session = Depends(get_db)):
    db.scalar(select(Athlete).where(Athlete.id == athlete.id).with_for_update())
    turn = db.scalar(select(CoachTurn).where(
        CoachTurn.athlete_id == athlete.id, CoachTurn.id == turn_id).with_for_update())
    if not turn:
        raise HTTPException(404, "Unknown turn")
    if turn.state != "pending":
        raise HTTPException(409, "Proposal already resolved")
    if payload.action == "accept":
        note = Note.model_validate(turn.proposal)
        record = db.scalar(select(CoachingProfile).where(
            CoachingProfile.athlete_id == athlete.id).with_for_update())
        prefs = Preferences.model_validate(record.preferences) if record else Preferences()
        if note not in prefs.notes:
            if len(prefs.notes) >= 200:
                raise HTTPException(409, "Memory full")
            prefs.notes.append(note)
            if not record:
                record = CoachingProfile(athlete_id=athlete.id, revision=0)
                db.add(record)
            record.preferences = prefs.model_dump(mode="json")
            record.updated_at = datetime.now(timezone.utc)
            record.revision += 1
        turn.state = "accepted"
    else:
        turn.state = "rejected"
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Profile changed") from None
    return view(turn)


@router.delete("")
def clear(athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    db.execute(delete(CoachTurn).where(CoachTurn.athlete_id == athlete.id))
    db.commit()
    return {"cleared": True}
