import uuid
import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.services.sync_service import IntervalsSyncService

router = APIRouter(prefix="/v1/sync", tags=["sync"])


@router.post("/intervals")
def sync_intervals(
    athlete_id: uuid.UUID,
    days: int = Query(default=7, ge=1, le=31),
    source_preference: str = Query(default="auto"),
    include_quality: bool = False,
    db: Session = Depends(get_db),
):
    try:
        result = IntervalsSyncService(db).sync(athlete_id=athlete_id, days=days, source_preference=source_preference)
        if include_quality:
            from app.services.session_quality import recent_refresh
            result["quality"] = recent_refresh(db, athlete_id)
        return result
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="Intervals timeout") from None
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        raise HTTPException(status_code=429 if status == 429 else 502,
                            detail="Intervals authorization failed" if status in (401, 403)
                            else "Intervals unavailable") from None
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Intervals unavailable") from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
