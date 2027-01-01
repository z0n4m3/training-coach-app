from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.test_lab import Capture, DecideFtp, RequestFtp, VoidTest
from app.services import test_lab
from app.services.performance_proposal_service import ProposalConflictError

router = APIRouter(prefix="/v1/test-lab", tags=["test-lab"])


def handle(exc):
    status = 409 if isinstance(exc, ProposalConflictError) else 404 if isinstance(exc, LookupError) else 400
    raise HTTPException(status, str(exc)) from exc


@router.get("")
def get(athlete_id: UUID, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    try:
        return test_lab.view(db, athlete_id)
    except (LookupError, ValueError) as exc:
        handle(exc)


@router.post("/results", status_code=201)
def record(payload: Capture, db: Session = Depends(get_db)):
    try:
        return test_lab.capture(db, payload)
    except (LookupError, ValueError) as exc:
        handle(exc)


@router.post("/proposals", status_code=201)
def propose(payload: RequestFtp, db: Session = Depends(get_db)):
    try:
        return test_lab.request_ftp(db, payload)
    except (LookupError, ValueError) as exc:
        handle(exc)


@router.post("/proposals/{proposal_id}")
def decide(proposal_id: UUID, payload: DecideFtp, db: Session = Depends(get_db)):
    try:
        return test_lab.decide_ftp(db, proposal_id, payload)
    except (LookupError, ValueError) as exc:
        handle(exc)


@router.post("/results/{test_id}")
def withdraw(test_id: UUID, payload: VoidTest, db: Session = Depends(get_db)):
    try:
        return test_lab.void_test(db, test_id, payload)
    except (LookupError, ValueError) as exc:
        handle(exc)
