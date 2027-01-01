"""Read-only Intervals stream import, versioned compact evidence and comparison."""
import hashlib
import json
from datetime import datetime, timezone, timedelta
from uuid import UUID

import httpx
from sqlalchemy import select

from app.clients.intervals import IntervalsClient
from app.core.config import settings
from app.domain import session_quality as domain
from app.domain.sport import normalize_sport
from app.models.entities import (
    CanonicalSession, CanonicalSessionSource, SourceActivity, SessionMetricSource,
    SessionMatch, PlannedSession, SessionAnalysis, SessionQuality, Device,
)


def inputs(db, session):
    sources = list(db.execute(
        select(SourceActivity, CanonicalSessionSource.role)
        .join(CanonicalSessionSource, CanonicalSessionSource.source_activity_id == SourceActivity.id)
        .where(CanonicalSessionSource.canonical_session_id == session.id,
               SourceActivity.athlete_id == session.athlete_id,
               SourceActivity.provider == "intervals")
        .order_by(SourceActivity.id)
    ))
    chosen = dict(db.execute(select(SessionMetricSource.metric_name, SessionMetricSource.source_activity_id)
                         .where(SessionMetricSource.canonical_session_id == session.id)).all())
    # One physical recording for the entire timeline. Prefer selected power;
    # fall back to selected HR or primary. Never splice streams from duplicates.
    source = next((s for s, _ in sources if s.id == chosen.get("avg_power_w")), None)
    if source is None:
        source = next((s for s, _ in sources if s.id == chosen.get("avg_hr_bpm")), None)
    if source is None:
        source = next((s for s, role in sources if role == "PRIMARY"), sources[0][0] if sources else None)
    plans = list(db.scalars(select(PlannedSession).join(SessionMatch, SessionMatch.planned_session_id == PlannedSession.id)
                     .where(SessionMatch.canonical_session_id == session.id,
                            SessionMatch.athlete_id == session.athlete_id,
                            PlannedSession.athlete_id == session.athlete_id).limit(2)))
    plan = plans[0] if len(plans) == 1 else None
    analysis = db.scalar(select(SessionAnalysis).where(SessionAnalysis.canonical_session_id == session.id,
                                                       SessionAnalysis.athlete_id == session.athlete_id))
    performance = (analysis.evidence or {}).get("performance") or {} if analysis else {}
    structure = plan.workout_structure or {} if plan else {}
    reference = structure.get("reference")
    selected = {c: bool(source and source.id == chosen.get(m)) for c, m in
                (("watts", "avg_power_w"), ("heartrate", "avg_hr_bpm"), ("cadence", "avg_cadence_rpm"))}
    if isinstance(reference, dict) and reference.get("device"):
        raw = (performance.get("power_profile") or {}).get("power_source_id")
        device = db.get(Device, UUID(raw)) if raw else None
        if not device or device.athlete_id != session.athlete_id or device.name != reference["device"]:
            selected["watts"] = False
    if isinstance(reference, dict) and reference.get("discipline") and reference["discipline"] != performance.get("discipline"):
        selected["watts"] = selected["heartrate"] = False
    if source and source.indoor is not None and performance.get("environment") != ("indoor" if source.indoor else "outdoor"):
        selected["watts"] = selected["heartrate"] = False
    fingerprint = hashlib.sha256(json.dumps([
        domain.VERSION, str(session.id), str(session.training_setup_id), session.indoor,
        [(str(s.id), s.payload_hash, role) for s, role in sources],
        str(source.id) if source else None, selected, performance,
        str(plan.id) if plan else None, structure, plan.targets if plan else None,
    ], sort_keys=True, default=str).encode()).hexdigest()
    return source, plan, structure, performance, selected, fingerprint


def current(db, session):
    """No provider/LLM calls. Never reuse analysis after changed input."""
    if normalize_sport(session.sport) != "cycling":
        return {"status": "unsupported_sport"}
    row = db.get(SessionQuality, session.id)
    if row is None:
        return {"status": "not_imported"}
    if row.fingerprint != inputs(db, session)[-1]:
        return {"status": "stale"}
    return row.result


def refresh(db, session, offset=None, force=False, reset_alignment=False, client=None):
    if normalize_sport(session.sport) != "cycling":
        return {"status": "unsupported_sport"}
    from app.models.entities import Athlete
    db.scalar(select(Athlete).where(Athlete.id == session.athlete_id).with_for_update())
    db.refresh(session)
    source, plan, structure, performance, selected, fingerprint = inputs(db, session)
    if source is None:
        return {"status": "no_source"}
    row = db.get(SessionQuality, session.id)
    same = row is not None and row.fingerprint == fingerprint
    old = row.result if same else {}
    old_offset = (old.get("interval") or {}).get("offset_s")
    explicit_offset = offset is not None
    if offset is None and not reset_alignment:
        offset = old_offset
    if not force and same and old.get("status") == "available" and offset == old_offset:
        return old
    if offset is not None and (not isinstance(offset, int) or not 0 <= offset < domain.MAX_SECONDS):
        raise ValueError("Invalid timeline offset")
    if client is None and not settings.intervals_api_key:
        return {"status": "not_configured"}
    if client is None:
        from app.services.intervals_access import allowed
        if not allowed(db, session.athlete_id):
            return {"status": "profile_unbound"}
    client = client or IntervalsClient(settings.intervals_base_url, settings.intervals_api_key,
                                       settings.intervals_athlete_id, timeout_s=6)
    try:
        # Some providers disallow access to detailed streams. Never turn this
        # into a failed workout or overwrite a still-current successful report.
        payload = client.activity_streams(source.provider_activity_id)
    except httpx.HTTPError:
        return {**old, "refresh_error": True} if old.get("status") == "available" else {"status": "provider_unavailable"}
    except ValueError:
        return {"status": "invalid_streams"}
    try:
        streams, length = domain.normalize(payload, (source.raw_payload or {}).get("elapsed_time"))
    except ValueError as exc:
        return {"status": str(exc)}
    if offset is not None and offset >= length:
        raise ValueError("Offset outside recorded timeline")
    # An edited provider timeline invalidates an earlier timing confirmation.
    times = next(item["data"] for item in payload if item.get("type") == "time")
    timeline_signature = hashlib.sha256(json.dumps(times, separators=(",", ":")).encode()).hexdigest()
    if not explicit_offset and old.get("timeline_signature") != timeline_signature:
        offset = None
    result = domain.analyze(streams, length, structure, performance, selected, offset)
    result["timeline_signature"] = timeline_signature
    result.update(source=dict(id=str(source.id), provider_activity_id=source.provider_activity_id,
                              recording_source=source.recording_source, selected=selected),
                  environment=performance.get("environment"), heat_planned=bool(structure.get("heat")),
                  plan_type=structure.get("type"), matched=plan is not None)
    if row is None:
        row = SessionQuality(canonical_session_id=session.id, fingerprint=fingerprint, result=result)
        db.add(row)
    else:
        row.fingerprint, row.result = fingerprint, result
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    return result


def recent_refresh(db, athlete_id, limit=3):
    sessions = list(db.scalars(select(CanonicalSession).where(
        CanonicalSession.athlete_id == athlete_id,
        CanonicalSession.start_at >= datetime.now(timezone.utc) - timedelta(days=30)
    ).order_by(CanonicalSession.start_at.desc()).limit(30)))
    statuses = []
    for session in sessions:
        if len(statuses) >= limit:
            break
        if normalize_sport(session.sport) != "cycling":
            continue
        try:
            if current(db, session)["status"] == "available":
                continue
            statuses.append(refresh(db, session)["status"])
        except Exception:
            db.rollback()
            statuses.append("analysis_unavailable")
    return {"attempted": len(statuses), "available": statuses.count("available"), "statuses": statuses}


def comparable(db, session, quality):
    """Candidate comparisons, never infer longitudinal improvement from uncontrolled rides."""
    if not session.training_setup_id or quality.get("status") != "available" or not quality.get("environment"):
        return []
    drift = quality.get("decoupling") or {}
    if (drift.get("status") != "steady_estimate" or quality.get("heat_planned")
            or quality.get("plan_type") != "steady" or not quality.get("source", {}).get("recording_source")):
        return []
    target_power = sum(h["power_w"] for h in drift["halves"]) / 2
    if target_power <= 0:
        return []
    others = db.scalars(select(CanonicalSession).join(SessionQuality).where(
        CanonicalSession.athlete_id == session.athlete_id,
        CanonicalSession.training_setup_id == session.training_setup_id,
        CanonicalSession.start_at < session.start_at,
        CanonicalSession.start_at >= session.start_at - timedelta(days=90),
    ).order_by(CanonicalSession.start_at.desc()).limit(20))
    comparisons = []
    for other in others:
        q = current(db, other)
        d = q.get("decoupling") or {}
        if (d.get("status") != "steady_estimate" or q.get("plan_type") != "steady"
                or q.get("heat_planned") or q.get("environment") != quality["environment"]
                or q.get("source", {}).get("recording_source") != quality["source"]["recording_source"]
                or abs(q["duration_s"]/quality["duration_s"]-1) > .15):
            continue
        p = sum(h["power_w"] for h in d["halves"]) / 2
        if abs(p/target_power-1) > .10:
            continue
        comparisons.append(dict(day=other.start_at.date().isoformat(), duration_s=q["duration_s"],
                                power_w=round(p, 1), drift_pct=d["drift_pct"]))
        if len(comparisons) == 5:
            break
    return comparisons


def coach_evidence(db, session):
    q = current(db, session)
    if q.get("status") != "available":
        return {"status": q["status"]}
    interval = q["interval"]
    # Bound LLM input. No raw streams, source/provider identifiers or device names.
    reps = interval.get("repetitions", [])
    return dict(status=q["status"], method=q["method"], environment=q["environment"],
                heat_planned=q["heat_planned"], selected_channels=q["source"]["selected"],
                interval=dict(status=interval["status"], repetitions_total=len(reps),
                              repetitions=reps[:60]),
                decoupling=q["decoupling"], durability=q["durability"],
                comparable=comparable(db, session, q))
