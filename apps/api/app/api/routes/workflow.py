from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.routes.coaching import athlete_or_404
from app.db.session import get_db
from app.models.entities import Athlete
from app.services.workflow import overview

router = APIRouter(prefix="/v1/workflow", tags=["coaching"])


@router.get("")
def get_workflow(athlete: Athlete = Depends(athlete_or_404), db: Session = Depends(get_db)):
    return overview(db, athlete)
