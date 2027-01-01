from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import and_, select, func
from sqlalchemy.orm import Session

from app.models.entities import (
    Athlete, CanonicalSession, Macrocycle, PlannedSession, Season,
    SessionMatch, TrainingWeek, SourceActivity,
)
from app.services.plan_service import PlanService
from app.services.session_query_service import SessionQueryService


def utc(value: datetime) -> datetime:
    # SQLite drops offsets. Calendar writes are normalized to UTC.
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def calendar_data(db: Session, athlete: UUID, start: datetime, end: datetime):
    if db.get(Athlete, athlete) is None:
        raise LookupError("Unknown athlete")
    plans = []
    query = (
        select(PlannedSession, CanonicalSession)
        .outerjoin(SessionMatch, and_(
            SessionMatch.planned_session_id == PlannedSession.id,
            SessionMatch.athlete_id == athlete,
        ))
        .outerjoin(CanonicalSession, and_(
            CanonicalSession.id == SessionMatch.canonical_session_id,
            CanonicalSession.athlete_id == athlete,
        ))
        .where(PlannedSession.athlete_id == athlete,
               PlannedSession.planned_start_at >= start,
               PlannedSession.planned_start_at < end)
        .order_by(PlannedSession.planned_start_at)
    )
    rows = db.execute(query).all()
    ids = {actual.id for _, actual in rows if actual}
    ambiguous = set(db.scalars(select(SessionMatch.canonical_session_id)
        .where(SessionMatch.athlete_id == athlete, SessionMatch.canonical_session_id.in_(ids))
        .group_by(SessionMatch.canonical_session_id).having(func.count() > 1)))
    for plan, actual in rows:
        targets = dict(plan.targets or {})
        rpe = targets.get("rpe")
        if isinstance(rpe, list) and len(rpe) == 2:
            targets["rpe"] = {"min": rpe[0], "max": rpe[1]}
        plans.append({
            **PlanService._planned_session(plan),
            "targets": targets,
            "planned_start_at": utc(plan.planned_start_at),
            "actual_id": actual.id if actual else None,
            "match_ambiguous": bool(actual and actual.id in ambiguous),
            "actual_start": utc(actual.start_at) if actual else None,
            "actual_s": actual.duration_s if actual else None,
        })
    sessions = []
    query = (
        select(CanonicalSession, PlannedSession.id)
        .outerjoin(SessionMatch, and_(
            SessionMatch.canonical_session_id == CanonicalSession.id,
            SessionMatch.athlete_id == athlete,
        ))
        .outerjoin(PlannedSession, and_(
            PlannedSession.id == SessionMatch.planned_session_id,
            PlannedSession.athlete_id == athlete,
        ))
        .where(CanonicalSession.athlete_id == athlete,
               CanonicalSession.start_at >= start,
               CanonicalSession.start_at < end)
        .order_by(CanonicalSession.start_at.desc())
    )
    groups = {}
    for actual, plan_id in db.execute(query):
        groups.setdefault(actual.id, []).append((actual, plan_id))
    for group in groups.values():
        actual, plan_id = group[0]
        sessions.append({
            **SessionQueryService._summary(actual),
            "start_at": utc(actual.start_at), "plan_id": plan_id if len(group) == 1 else None,
            "match_ambiguous": len(group) > 1,
        })
    sports = db.scalars(select(SourceActivity.sport).where(
        SourceActivity.athlete_id == athlete
    ).distinct().order_by(SourceActivity.sport)).all()
    return {"plans": plans, "sessions": sessions, "sports": sports}


def planning_week(db: Session, athlete: UUID, day: date) -> TrainingWeek:
    # Serialize creation of the calendar hierarchy for this athlete.
    if not db.scalar(select(Athlete).where(Athlete.id == athlete).with_for_update()):
        raise LookupError("Unknown athlete")
    start = day - timedelta(days=day.weekday())
    end = start + timedelta(days=6)
    weeks = db.scalars(select(TrainingWeek).where(
        TrainingWeek.athlete_id == athlete,
        TrainingWeek.start_date <= end, TrainingWeek.end_date >= start,
    )).all()
    covering = [w for w in weeks if w.start_date <= day <= w.end_date]
    if len(covering) == 1:
        return covering[0]
    if weeks:
        raise ValueError("Overlapping training weeks")

    blocks = db.scalars(select(Macrocycle).where(
        Macrocycle.athlete_id == athlete,
        Macrocycle.start_date <= end, Macrocycle.end_date >= start,
    )).all()
    if blocks:
        if len(blocks) != 1 or blocks[0].start_date > start or blocks[0].end_date < end:
            raise ValueError("Ambiguous macrocycle")
        block = blocks[0]
    else:
        # Keep ad hoc weeks separate from athlete-defined seasons.
        year = day.isocalendar().year
        first = date.fromisocalendar(year, 1, 1)
        last = date.fromisocalendar(year + 1, 1, 1) - timedelta(days=1)
        season = Season(athlete_id=athlete, name=f"Kalendarz {year}",
                        start_date=first, end_date=last)
        db.add(season)
        db.flush()
        block = Macrocycle(athlete_id=athlete, season_id=season.id,
                           name="Plan własny", sequence=1, start_date=first, end_date=last)
        db.add(block)
        db.flush()
    number = (start - block.start_date).days // 7 + 1
    week = TrainingWeek(athlete_id=athlete, macrocycle_id=block.id,
                        start_date=start, end_date=end, week_number=number)
    db.add(week)
    db.flush()
    return week
