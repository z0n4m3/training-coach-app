"""Orchestrates measured tests, restricted comparisons and reviewed FTP changes."""
import hashlib
import json
from datetime import datetime, timezone, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import and_, select
from sqlalchemy.exc import IntegrityError

from app.clients.intervals import IntervalsClient
from app.core.config import settings
from app.domain import test_lab as d
from app.domain.session_quality import normalize
from app.domain.sport import normalize_sport
from app.models.entities import (
    Athlete, CanonicalSession, CanonicalSessionSource, Device, PerformanceTest,
    PerformanceTestResult, PerformanceChangeProposal, SourceActivity, TrainingSetup,
    SeasonStrategy, ZoneSet,
)
from app.schemas.performance_tests import PerformanceTestCreate, PerformanceTestResultCreate
from app.schemas.performance_proposals import FtpProposalCreate, FtpProposalApproval, PerformanceProposalDecision
from app.services.coaching_context import aware, context
from app.services.performance_test_service import PerformanceTestService
from app.services.performance_test_analysis_service import PerformanceTestAnalysisService
from app.services.performance_proposal_service import PerformanceProposalService, ProposalConflictError
from app.services.training_setup_service import TrainingSetupService


class RecordingError(ValueError):
    """Provider or recording unavailable; never invent samples."""


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def athlete_or_error(db, uid):
    athlete = db.get(Athlete, uid)
    if athlete is None:
        raise LookupError("Athlete not found")
    return athlete


def power_devices(db, uid):
    return [x for x in db.scalars(select(Device).where(
        Device.athlete_id == uid, Device.category.in_(("power_meter", "trainer"))
    ).order_by(Device.name, Device.id)) if x.category == "power_meter" or (x.capabilities or {}).get("power_measurement") is True]


def capture(db, payload, now=None, client=None):
    now = now or datetime.now(timezone.utc)
    athlete_or_error(db, payload.athlete_id)
    session = None
    tested_at = payload.tested_at
    if payload.canonical_session_id:
        session = db.get(CanonicalSession, payload.canonical_session_id)
        if session is None or session.athlete_id != payload.athlete_id:
            raise LookupError("Canonical session not found")
        if normalize_sport(session.sport) != "cycling":
            raise ValueError("Cycling test requires a cycling session")
        if session.indoor is not None and payload.environment != ("indoor" if session.indoor else "outdoor"):
            raise ValueError("Environment conflicts with linked session")
        tested_at = aware(session.start_at)
    tested_at = aware(tested_at).astimezone(timezone.utc)
    if tested_at > now:
        raise ValueError("A completed test cannot be future dated")
    identity = str(session.id) if session else tested_at.isoformat()
    key = digest([str(payload.athlete_id), payload.protocol, identity,
                  None if session else payload.environment, None if session else payload.discipline])
    submission = digest(payload.model_dump(mode="json"))

    def existing():
        previous = db.scalar(select(PerformanceTest).where(
            PerformanceTest.athlete_id == payload.athlete_id,
            PerformanceTest.capture_key == key,
        ))
        if previous:
            if (previous.protocol_data or {}).get("submission_digest") != submission:
                raise ProposalConflictError("Test already recorded for this context; do not duplicate")
            return PerformanceTestService(db).get(athlete_id=payload.athlete_id, test_id=previous.id)
        return None

    found = existing()
    if found:
        return found
    if session and db.scalar(select(PerformanceTest.id).where(
        PerformanceTest.canonical_session_id == session.id,
        PerformanceTest.athlete_id == payload.athlete_id,
        PerformanceTest.voided_at.is_(None),
        PerformanceTest.test_type == ("ftp" if payload.protocol == d.FTP else "durability")
    ).limit(1)):
        raise ProposalConflictError("A test of this type is already linked to this session")

    devices = {x.id: x for x in power_devices(db, payload.athlete_id)}
    results = []
    timings = []
    for obs in payload.observations:
        device = devices.get(obs.power_source_id)
        if device is None:
            raise LookupError("Power source not found")
        if device.category == "trainer" and payload.environment != "indoor":
            raise ValueError("Trainer is an indoor power source")
        derivation = {"method": obs.mode, "athlete_confirmed_source": True}
        if obs.mode == "manual":
            values = obs.model_dump(exclude_none=True)
        else:
            source = db.scalar(select(SourceActivity).join(CanonicalSessionSource,
                CanonicalSessionSource.source_activity_id == SourceActivity.id).where(
                SourceActivity.id == obs.source_activity_id,
                SourceActivity.athlete_id == payload.athlete_id,
                CanonicalSessionSource.canonical_session_id == session.id,
                SourceActivity.provider == "intervals",
            ))
            if source is None:
                raise LookupError("Recording not linked to this session")
            if source.indoor is not None and payload.environment != ("indoor" if source.indoor else "outdoor"):
                raise ValueError("Environment conflicts with selected recording")
            if not settings.intervals_api_key and client is None:
                raise RecordingError("INTERVALS_API_KEY is not configured")
            if client is None:
                from app.services.intervals_access import require
                require(db, payload.athlete_id)
            provider = client or IntervalsClient(settings.intervals_base_url, settings.intervals_api_key,
                                                settings.intervals_athlete_id, timeout_s=6)
            try:
                raw = provider.activity_streams(source.provider_activity_id)
                streams, _ = normalize(raw, (source.raw_payload or {}).get("elapsed_time"))
            except (httpx.HTTPError, ValueError, TypeError) as exc:
                raise RecordingError("Could not read validated Intervals streams") from exc
            if "watts" not in streams:
                raise RecordingError("Selected recording has no measured power")
            values = d.from_stream(streams["watts"], payload.protocol, obs)
            derivation.update(source_activity_id=str(source.id), provider_activity_id=source.provider_activity_id,
                              recording_source=source.recording_source, payload_hash=source.payload_hash,
                              offsets={k: values[k] for k in ("preload_start_s", "five_start_s", "twenty_start_s") if k in values},
                              power_sample_coverage=1.0)
        metrics = d.evaluate(payload.protocol, values, payload.body_mass_kg, payload.protocol_completed,
                             payload.comparable_conditions, payload.heat, obs.mode)
        if payload.protocol == d.UDT:
            timings.append((metrics["preload_s"], metrics["recovery_s"]))
        if metrics["estimated_ftp_w"] is not None:
            derivation.update(formula="0.95 * mean_20_min_w", factor=.95, limits="field_estimate_only")
        results.append(PerformanceTestResultCreate(
            power_source_id=device.id, observed_power_w=metrics["power20_w"],
            measurement_window_s=1200, estimated_ftp_w=metrics["estimated_ftp_w"],
            estimate_method="protocol_formula" if metrics["estimated_ftp_w"] is not None else "none",
            # A user-confirmed effort still cannot establish lab-grade confidence.
            confidence="medium" if metrics["eligible"] and obs.mode == "streams" else "low",
            derivation=derivation, metrics={"test_lab": metrics},
        ))
    if timings and (max(x[0] for x in timings)-min(x[0] for x in timings)>60
                    or max(x[1] for x in timings)-min(x[1] for x in timings)>60):
        raise ValueError("Measurements do not describe the same UDT phases")
    data = PerformanceTestCreate(
        athlete_id=payload.athlete_id, environment=payload.environment, discipline=payload.discipline,
        test_type="ftp" if payload.protocol == d.FTP else "durability", protocol=payload.protocol,
        tested_at=tested_at, canonical_session_id=payload.canonical_session_id,
        training_setup_id=payload.training_setup_id, notes=payload.notes,
        protocol_data={"version": d.VERSION, "submission_digest": submission,
                       "body_mass_kg": payload.body_mass_kg, "protocol_completed": payload.protocol_completed,
                       "comparable_conditions": payload.comparable_conditions, "heat": payload.heat},
        results=results,
    )
    # Serialize laboratory writes with coaching decisions only after network IO.
    db.scalar(select(Athlete).where(Athlete.id == payload.athlete_id).with_for_update())
    found = existing()
    if found:
        return found
    try:
        return PerformanceTestService(db).create(data, capture_key=key)
    except IntegrityError:
        db.rollback()
        found = existing()
        if found:
            return found
        raise


def history(db, uid, timezone_name, now, limit=160):
    zone = ZoneInfo(timezone_name)
    rows = db.execute(select(PerformanceTest, PerformanceTestResult, Device)
                      .join(PerformanceTestResult, and_(PerformanceTestResult.performance_test_id == PerformanceTest.id,
                                                       PerformanceTestResult.athlete_id == uid))
                      .join(Device, and_(Device.id == PerformanceTestResult.power_source_id, Device.athlete_id == uid))
                      .where(PerformanceTest.athlete_id == uid, PerformanceTest.tested_at <= now)
                      .order_by(PerformanceTest.tested_at.desc(), PerformanceTest.id.desc(),
                                PerformanceTestResult.power_source_id).limit(limit)).all()
    result = []
    for test, obs, device in rows:
        meta = (obs.metrics or {}).get("test_lab")
        actual = bool((test.capture_key or test.voided_at) and (test.protocol_data or {}).get("version") == d.VERSION and isinstance(meta, dict))
        base = dict(test_id=str(test.id), day=aware(test.tested_at).astimezone(zone).date().isoformat(),
                    tested_at=aware(test.tested_at).isoformat(), device_id=str(device.id), device=device.name,
                    setup_id=str(test.training_setup_id) if test.training_setup_id else None,
                    environment=test.environment, discipline=test.discipline, protocol=test.protocol,
                    test_type=test.test_type, capture=actual, observed_w=obs.observed_power_w,
                    measurement_window_s=obs.measurement_window_s, confidence=obs.confidence)
        if actual:
            base.update(meta)
        else:
            base.update(eligible=False, mode="legacy", reasons=["legacy_record"],
                        power20_w=obs.observed_power_w if obs.measurement_window_s == 1200 else None,
                        estimated_ftp_w=obs.estimated_ftp_w)
        base["voided"] = test.voided_at is not None
        if base["voided"]:
            base["eligible"] = False
            base["reasons"] = ["withdrawn"]
            base["void_reason"] = test.void_reason
        result.append(base)
    # A comparison cannot use a second result from the same physical test as baseline.
    strategy = db.scalar(select(SeasonStrategy).where(SeasonStrategy.athlete_id == uid,
                                                     SeasonStrategy.state == "active"))
    blocks = (strategy.proposal or {}).get("blocks", []) if strategy else []
    for item in result:
        item["block"] = next((b["name"] for b in blocks if b["start"] <= item["day"] <= b["end"]), None)
    for i, item in enumerate(result):
        comparison = None
        if item["eligible"]:
            for previous in result[i+1:]:
                if item["test_id"] == previous["test_id"] or item["tested_at"] <= previous["tested_at"]:
                    continue
                comparison = d.compare(item, previous)
                if comparison:
                    comparison["previous_block"] = previous["block"]
                    break
        item["comparison"] = comparison
    return result


def group_key(row):
    return row["device_id"], row["environment"], row["discipline"]


def reviews(rows, devices, data):
    """Signals for the coach, not a calendar or hard readiness rule."""
    devices_by_name = {v.name: v for v in devices}
    active_ids = {str(v.id) for v in devices if v.active}
    groups = {group_key(r): r["device"] for r in rows if r["discipline"] and r["device_id"] in active_ids and not r["voided"]}
    for z in data["zones"]:
        device = devices_by_name.get(z.get("device"))
        if device and device.active and z.get("discipline") and normalize_sport(z["sport"]) == "cycling":
            groups[(str(device.id), z["environment"], z["discipline"])] = device.name
    today = datetime.fromisoformat(str(data["today"])).date()
    # These are caution signals from data already available; no inference of medical readiness.
    recent = [r for r in data["history"]["reports"]
              if 0 <= (today-datetime.fromisoformat(str(r["day"])).date()).days <= 2]
    near_event = any(g.get("priority") == "A" and g.get("day")
                     and 0 <= (datetime.fromisoformat(str(g["day"])).date()-today).days <= 7
                     for g in data["events"]+data["preferences"]["aims"])
    cautions = []
    if any((r.get("legs") or 0) >= 4 or (r.get("rpe") or 0) >= 8 for r in recent):
        cautions.append("recent_high_fatigue_or_effort")
    if near_event:
        cautions.append("major_event_near")
    if not recent:
        cautions.append("readiness_unknown")
    result = []
    for (device_id, env, disc), name in sorted(groups.items(), key=lambda x:(x[0][1], x[1], x[0][2])):
        for protocol, horizon in ((d.FTP,d.FTP_REVIEW_DAYS),(d.UDT,d.UDT_REVIEW_DAYS)):
            recent_rows = [r for r in rows if group_key(r)==(device_id,env,disc)
                           and r["protocol"]==protocol and not r["voided"]]
            last = recent_rows[0] if recent_rows else None
            age = (today-datetime.fromisoformat(last["day"]).date()).days if last else None
            signal = ("baseline_missing" if not last else "review_measurement" if not last["eligible"]
                      else "review_due" if age>=horizon else "recent")
            result.append(dict(device_id=device_id, device=name, environment=env, discipline=disc,
                               protocol=protocol, status=signal, review_after_days=horizon,
                               last_day=last["day"] if last else None, age_days=age, cautions=cautions,
                               automatic_test=False))
    return result[:24]


def candidate(db, uid, row, now):
    if not row.get("capture") or row["protocol"] != d.FTP or not row["eligible"]:
        return None
    device = db.get(Device, UUID(row["device_id"]))
    if not device or not device.active:
        return None
    if (now-aware(datetime.fromisoformat(row["tested_at"]))).days >= d.FTP_REVIEW_DAYS:
        return None
    direct = PerformanceTestAnalysisService(db).ftp_proposal(
        athlete_id=uid, power_source_id=UUID(row["device_id"]), environment=row["environment"],
        discipline=row["discipline"], at=now)
    e = direct.get("evidence")
    if not e or str(e["latest_test_id"]) != row["test_id"]:
        return None
    if direct["status"] not in ("review_required", "no_change"):
        return None
    status = direct["status"]
    zone = db.get(ZoneSet, direct["current"]["zone_set_id"]) if direct["current"]["zone_set_id"] else None
    if status == "review_required" and zone is not None and zone.power_zones:
        status = "custom_zones_review"
    return dict(test_id=row["test_id"], device_id=row["device_id"], device=row["device"],
                environment=row["environment"], discipline=row["discipline"],
                current_ftp_w=direct["current"]["ftp_w"], proposed_ftp_w=direct["proposed_ftp_w"],
                delta_w=direct["delta_w"], delta_pct=direct["delta_pct"], status=status,
                day=row["day"], confidence=direct["confidence"])


def candidates(db, uid, rows, now):
    seen = set()
    result = []
    for row in rows:
        if row["test_type"] != "ftp" or row["voided"]:
            continue
        key = group_key(row)
        if key in seen:
            continue
        seen.add(key)  # newest incomplete/legacy record blocks an older candidate
        entry = candidate(db, uid, row, now)
        if entry:
            result.append(entry)
    return result[:24]


def test_sessions(db, uid, now):
    sessions = list(db.scalars(select(CanonicalSession).where(
        CanonicalSession.athlete_id == uid, CanonicalSession.start_at <= now
    ).order_by(CanonicalSession.start_at.desc()).limit(120)))
    sessions = [s for s in sessions if normalize_sport(s.sport) == "cycling"][:60]
    by_session = {s.id: [] for s in sessions}
    if sessions:
        for sid, source in db.execute(select(CanonicalSessionSource.canonical_session_id, SourceActivity)
            .join(SourceActivity, SourceActivity.id == CanonicalSessionSource.source_activity_id)
            .where(CanonicalSessionSource.canonical_session_id.in_(by_session),
                   SourceActivity.athlete_id == uid, SourceActivity.provider == "intervals")
            .order_by(SourceActivity.id)):
            by_session[sid].append(dict(id=str(source.id), name=source.name, recording_source=source.recording_source,
                                        start_at=aware(source.start_at).isoformat()))
    return [dict(id=str(s.id), start_at=aware(s.start_at).isoformat(), indoor=s.indoor,
                 duration_s=s.duration_s, name=next((x["name"] for x in by_session[s.id] if x["name"]), "Jazda"),
                 training_setup_id=str(s.training_setup_id) if s.training_setup_id else None,
                 recordings=by_session[s.id]) for s in sessions]


def collect(db, athlete, data, now):
    # Both UI and LLM see the same deterministic evidence.
    devices = power_devices(db, athlete.id)
    rows = history(db, athlete.id, data["timezone"], now)
    return rows, reviews(rows, devices, data), candidates(db, athlete.id, rows, now), devices


def view(db, uid):
    athlete = athlete_or_error(db, uid)
    now = datetime.now(timezone.utc)
    # jsonable_encoder so preferences and dates match the model context.
    from fastapi.encoders import jsonable_encoder
    data = jsonable_encoder(context(db, athlete, now))
    rows, signals, proposals, devices = collect(db, athlete, data, now)
    setups = TrainingSetupService(db).list(athlete_id=uid)
    pending = PerformanceProposalService(db).list(athlete_id=uid)
    return dict(history=rows, recommendations=signals, candidates=proposals,
                devices=[dict(id=str(x.id), name=x.name, category=x.category, active=x.active) for x in devices],
                setups=[{k:s[k] for k in ("id","name","environment","discipline","device_roles")} for s in setups],
                sessions=test_sessions(db, uid, now), proposals=pending[:40], today=data["today"])


def coach_evidence(db, athlete, data, now):
    rows, signals, proposals, _ = collect(db, athlete, data, now)
    # Strip IDs, device metadata and notes; only whitelisted calculations, no raw streams.
    keys = ("day","device","environment","discipline","protocol","mode","eligible","reasons",
            "block","power20_w","power20_wkg","power5_w","power5_wkg","preload_kj","preload_kj_kg",
            "preload_s","recovery_s","estimated_ftp_w","heat","confidence","measurement_window_s","observed_w")
    out = []
    for r in [x for x in rows if not x["voided"]][:20]:
        item = {k:r[k] for k in keys if k in r}
        if r.get("comparison"):
            item["comparison"] = {k:v for k,v in r["comparison"].items() if k != "previous_test_id"}
        out.append(item)
    return dict(results=out, review_signals=[{k:v for k,v in x.items() if k!="device_id"} for x in signals[:16]],
                ftp_candidates=[{k:v for k,v in x.items() if k not in ("test_id","device_id")} for x in proposals],
                review_intervals_are_product_defaults=True)


def request_ftp(db, payload):
    athlete_or_error(db, payload.athlete_id)
    db.scalar(select(Athlete).where(Athlete.id == payload.athlete_id).with_for_update())
    data = view(db, payload.athlete_id)
    item = next((x for x in data["candidates"] if x["test_id"] == str(payload.test_id)
                 and x["device_id"] == str(payload.power_source_id) and x["status"] == "review_required"), None)
    if not item:
        raise ProposalConflictError("No current reviewable FTP estimate for this test")
    return PerformanceProposalService(db).create_ftp_proposal(FtpProposalCreate(
        athlete_id=payload.athlete_id, power_source_id=payload.power_source_id,
        environment=item["environment"], discipline=item["discipline"]), expected_test_id=payload.test_id)


def decide_ftp(db, proposal_id, payload):
    athlete_or_error(db, payload.athlete_id)
    db.scalar(select(Athlete).where(Athlete.id == payload.athlete_id).with_for_update())
    service = PerformanceProposalService(db)
    proposal = service.get(athlete_id=payload.athlete_id, proposal_id=proposal_id)
    if payload.action == "reject":
        return service.reject_proposal(proposal_id=proposal_id,
                                       payload=PerformanceProposalDecision(athlete_id=payload.athlete_id))
    if proposal["status"] == "approved":
        return proposal
    if proposal["source_performance_test"]["protocol"] == d.FTP:
        data = view(db, payload.athlete_id)
        item = next((x for x in data["candidates"]
                     if x["test_id"] == str(proposal["source_performance_test"]["id"])
                     and x["device_id"] == str(proposal["power_source"]["id"])
                     and x["status"] == "review_required"
                     and x["proposed_ftp_w"] == proposal["proposed_ftp_w"]
                     and x["current_ftp_w"] == proposal["baseline_ftp_w"]), None)
        if not item:
            raise ProposalConflictError("Test or baseline changed; refresh the proposal")
    # Start approved reference now. Do not silently rewrite past workouts.
    return service.approve_ftp_proposal(proposal_id=proposal_id, payload=FtpProposalApproval(
        athlete_id=payload.athlete_id, effective_from=datetime.now(timezone.utc)))


def void_test(db, test_id, payload):
    """Withdraw erroneous capture, keeping the audit record. Never undo approved FTP."""
    athlete_or_error(db, payload.athlete_id)
    db.scalar(select(Athlete).where(Athlete.id == payload.athlete_id).with_for_update())
    test = db.scalar(select(PerformanceTest).where(
        PerformanceTest.id == test_id, PerformanceTest.athlete_id == payload.athlete_id
    ).with_for_update())
    if not test:
        raise LookupError("Test not found")
    if test.voided_at:
        return {"test_id":test.id, "status":"withdrawn"}
    if not test.capture_key:
        raise ValueError("Only MVP 10 captures can be withdrawn here")
    proposals = list(db.scalars(select(PerformanceChangeProposal).where(
        PerformanceChangeProposal.athlete_id == payload.athlete_id,
        PerformanceChangeProposal.source_performance_test_id == test.id
    ).with_for_update()))
    if any(p.status == "approved" for p in proposals):
        raise ProposalConflictError("An approved FTP refers to this test; first review the reference")
    now = datetime.now(timezone.utc)
    for proposal in proposals:
        if proposal.status == "pending":
            proposal.status = "superseded"
            proposal.decided_at = now
            proposal.decision_note = "Source test withdrawn"
    test.voided_at = now
    test.void_reason = payload.reason
    test.capture_key = None  # allow a corrected capture while keeping original observations
    db.commit()
    return {"test_id":test.id, "status":"withdrawn"}
