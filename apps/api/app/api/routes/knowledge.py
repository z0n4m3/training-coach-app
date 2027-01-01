from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.services import knowledge

router = APIRouter(prefix="/v1/knowledge", tags=["coaching"])

@router.get("")
def catalog(response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return knowledge.view(db)

@router.post("")
def refresh(response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return knowledge.refresh(db, force=True)
