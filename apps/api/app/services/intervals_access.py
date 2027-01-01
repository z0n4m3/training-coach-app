"""One Intervals account per private deployment; never mix local profiles."""
from sqlalchemy import select
from app.core.config import settings
from app.models.entities import Athlete


def allowed(db, uid):
    bound = settings.intervals_local_athlete_id.strip()
    if bound:
        return str(uid) == bound
    # No need for another secret: a single local profile may use the account.
    # With several profiles require an explicit local UUID in server configuration.
    ids = list(db.scalars(select(Athlete.id).limit(2)))
    return ids == [uid]


def require(db, uid):
    if not allowed(db, uid):
        raise ValueError("Intervals account is not assigned to this local profile")


def freshness(db, uid, now):
    from datetime import timedelta
    from app.models.entities import SyncState
    from app.services.coaching_context import aware
    state = db.get(SyncState, (uid, "intervals.activities"))
    success = aware(state.last_successful_sync) if state and state.last_successful_sync else None
    configured = bool(settings.intervals_api_key.strip())
    access = allowed(db, uid)
    status = ("not_configured" if not configured else "profile_unbound" if not access
              else "error" if state and state.status == "error"
              else "interrupted" if state and state.status == "running"
              else "never" if not success
              else "stale" if now - success > timedelta(hours=48)
              else "fresh")
    return dict(status=status, last_success=success, allowed=configured and access, max_age_hours=48)
