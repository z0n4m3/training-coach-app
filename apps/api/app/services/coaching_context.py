from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, select

from app.models.entities import (
    CanonicalSession, CoachingProfile, Device, GoalEvent, PlannedSession, SessionFeedback,
    SportProfile, User, ZoneSet,
)
from app.schemas.coaching import Preferences


def aware(dt):
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def context(db, athlete, now):
    athlete_id = athlete.id
    user = db.get(User, athlete.user_id)
    try:
        zone = ZoneInfo(user.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        zone = timezone.utc
    today = now.astimezone(zone).date()
    start = datetime.combine(today - timedelta(days=27), time.min, zone)
    record = db.get(CoachingProfile, athlete_id)
    prefs = Preferences.model_validate(record.preferences) if record else Preferences()
    current = [n for n in prefs.notes if n.since <= today and
               (n.until is None or today <= n.until)]
    events = db.scalars(select(GoalEvent).where(
        GoalEvent.athlete_id == athlete_id,
        GoalEvent.event_start_at >= datetime.combine(today, time.min, zone).astimezone(timezone.utc),
    ).order_by(GoalEvent.event_start_at)).all()
    zones = {}
    for profile, values, device, active in db.execute(
        select(SportProfile, ZoneSet, Device.name, Device.active)
        .join(ZoneSet, ZoneSet.sport_profile_id == SportProfile.id)
        .outerjoin(Device, and_(Device.id == SportProfile.power_source_id,
                                Device.athlete_id == athlete_id))
        .where(SportProfile.athlete_id == athlete_id, ZoneSet.athlete_id == athlete_id,
               ZoneSet.effective_from <= now)
        .order_by(ZoneSet.effective_from.desc(), ZoneSet.id)
    ):
        if profile.power_source_id is not None and (not device or not active):
            continue
        zones.setdefault(profile.id, {
            "sport": profile.sport, "discipline": profile.discipline,
            "environment": profile.environment, "device": device,
            "ftp_w": values.ftp_w, "hr": values.threshold_hr_bpm,
            "source": values.source, "since": aware(values.effective_from).astimezone(zone).date(),
        })

    # One row per canonical session, irrespective of how many devices recorded it.
    rows = db.execute(
        select(CanonicalSession, SessionFeedback)
        .outerjoin(SessionFeedback, and_(
            SessionFeedback.canonical_session_id == CanonicalSession.id,
            SessionFeedback.athlete_id == athlete_id))
        .where(CanonicalSession.athlete_id == athlete_id,
               CanonicalSession.start_at >= start.astimezone(timezone.utc),
               CanonicalSession.start_at <= now).order_by(CanonicalSession.start_at.desc(), CanonicalSession.id)
    ).all()
    # Four trailing seven-day windows, ending today (partial day).
    # These are deterministic summaries of canonical sessions, never source recordings.
    trailing = []
    for period in range(3, -1, -1):
        end_day = today - timedelta(days=7 * period)
        first_day = end_day - timedelta(days=6)
        period_rows = [(s, f) for s, f in rows
                       if first_day <= aware(s.start_at).astimezone(zone).date() <= end_day]
        sports = {}
        for s, f in period_rows:
            item = sports.setdefault(s.sport, {"count": 0, "known": 0, "seconds": 0,
                                                "rpe_count": 0, "rpe_sum": 0})
            item["count"] += 1
            if s.duration_s is not None:
                item["known"] += 1
                item["seconds"] += s.duration_s
            if f and f.rpe is not None:
                item["rpe_count"] += 1
                item["rpe_sum"] += f.rpe
        for item in sports.values():
            item["seconds"] = item["seconds"] if item["known"] else None
            score = item.pop("rpe_sum")
            item["mean_rpe"] = round(score / item["rpe_count"], 2) if item["rpe_count"] else None
        trailing.append({"start": first_day, "end": end_day, "sports": sports,
                         "includes_partial_today": period == 0})
    durations = [s.duration_s for s, _ in rows if s.duration_s is not None]
    reports = [
        {"session_id": s.id, "day": aware(s.start_at).astimezone(zone).date(),
         "sport": s.sport, "rpe": f.rpe, "legs": f.leg_fatigue, "comment": f.comment}
        for s, f in rows if f and (f.rpe is not None or f.leg_fatigue is not None or f.comment)
    ]
    schedule = {}
    stop = today + timedelta(days=14)
    for plan in db.scalars(select(PlannedSession).where(
        PlannedSession.athlete_id == athlete_id,
        PlannedSession.status == "planned",
        PlannedSession.planned_start_at >= datetime.combine(today, time.min, zone).astimezone(timezone.utc),
        PlannedSession.planned_start_at < datetime.combine(stop, time.min, zone).astimezone(timezone.utc),
    ).order_by(PlannedSession.planned_start_at, PlannedSession.id)):
        if (plan.workout_structure or {}).get("outcome") in {"skipped", "replacement"}:
            continue
        day = aware(plan.planned_start_at).astimezone(zone).date()
        item = schedule.setdefault(day, {"day": day, "seconds": 0, "missing": 0})
        if plan.planned_duration_s is None:
            item["missing"] += 1
        else:
            item["seconds"] += plan.planned_duration_s
    return {
        "schedule": list(schedule.values()),
        "revision": record.revision if record else 0,
        "updated": aware(record.updated_at) if record else None,
        "today": today, "timezone": str(zone), "preferences": prefs,
        "active_notes": current,
        "events": [{"name": event.name, "priority": event.priority,
                    "day": aware(event.event_start_at).astimezone(zone).date(),
                    "target": event.goal_text, "distance_km": event.distance_km,
                    "target_time_s": event.target_time_s} for event in events],
        "zones": list(zones.values()),
        "history": {"count": len(rows), "known": len(durations),
                    "seconds": sum(durations) if durations else None,
                    "report_count": len(reports), "reports": reports[:5], "trailing_7d": trailing},
    }
