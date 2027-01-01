from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.entities import Athlete, CoachingProfile
from app.schemas.coaching import ProfileWrite
from app.services.coaching_context import context

router = APIRouter(prefix="/v1/coaching", tags=["coaching"])


def athlete_or_404(athlete_id: UUID, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    athlete = db.get(Athlete, athlete_id)
    if athlete is None:
        raise HTTPException(404, "Unknown athlete")
    return athlete


@router.get("")
def read_profile(athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    return context(db, athlete, datetime.now(timezone.utc))


@router.put("")
def save_profile(payload: ProfileWrite, athlete: Athlete = Depends(athlete_or_404),
                 db: Session = Depends(get_db)):
    db.scalar(select(Athlete).where(Athlete.id == athlete.id).with_for_update())
    now = datetime.now(timezone.utc)
    # A preference selects an already approved power reference, never creates one.
    zones = context(db, athlete, now)["zones"]
    for environment, choice in payload.preferences.power_references.items():
        if not any(z["sport"] == "cycling" and z["environment"] == environment
                   and z["device"] == choice.device and z["discipline"] == choice.discipline
                   and z["ftp_w"] is not None for z in zones):
            raise HTTPException(422, "Power reference not available for this context")
    values = dict(preferences=payload.preferences.model_dump(mode="json"),
                  revision=payload.revision + 1, updated_at=now)
    try:
        if payload.revision == 0:
            db.add(CoachingProfile(athlete_id=athlete.id, **values))
        else:
            result = db.execute(update(CoachingProfile).where(
                CoachingProfile.athlete_id == athlete.id,
                CoachingProfile.revision == payload.revision).values(**values))
            if result.rowcount != 1:
                raise HTTPException(409, "Profile changed")
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Profile changed") from exc
    return context(db, athlete, now)
