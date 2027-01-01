"""Read-only, deterministic coaching queue. Existing modules remain the write authority."""
from datetime import datetime, time, timedelta, timezone
from hashlib import sha256
import json
from zoneinfo import ZoneInfo

from sqlalchemy import and_, select, func

from app.core.config import settings
from app.models.entities import (
    CanonicalSession, CoachTurn, PlanAdjustment, PlannedSession,
    SeasonStrategy, SessionFeedback, SessionMatch, WeeklyPlan,
)
from app.services import ai_coach, adjustment, strategy, weekly_plan
from app.services.coaching_context import aware
from app.services import intervals_access


def review_signature(data, req):
    """Fingerprint *reviewed evidence*, not the previous draft or its own receipt.

    Include the remaining calendar after the accepted changes, and actual reports.
    An old signal alone does not require the same review again. New evidence does.
    No IDs or volatile timestamps from the knowledge cache are included.
    """
    raw = [
        data["revision"], data["zones"], data["approved_strategy"],
        data["sessions"], data["history"]["reports"],
        data.get("performance_tests", {}).get("results", []),
        req["signals"], req["candidates"],
        # A change in the protected future plan is also relevant.
        [dict(day=d["day"], protected=d["protected"], actual=d["actual"])
         for d in req["days"]],
    ]
    return sha256(json.dumps(raw, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def latest(db, cls, uid, state, week=None):
    query = select(cls).where(cls.athlete_id == uid, cls.state == state)
    if week is not None:
        query = query.where(cls.week_start == week)
    return db.scalar(query.order_by(cls.created_at.desc(), cls.id.desc()).limit(1))


def review_view(row, fingerprint=None, stale=None):
    if not row:
        return None
    return dict(id=str(row.id), state=row.state, created_at=aware(row.created_at),
                needs_review=bool(stale if stale is not None else
                                  row.state == "draft" and row.fingerprint != fingerprint))


def weekly_state(db, uid, data, start):
    req, blockers, fp = weekly_plan.prepare(db, uid, data, start)
    draft = latest(db, WeeklyPlan, uid, "draft", start)
    accepted = latest(db, WeeklyPlan, uid, "accepted", start)
    return dict(start=start, draft=review_view(draft, fp, bool(blockers or draft.fingerprint != fp) if draft else None),
                accepted=review_view(accepted, stale=False),
                objective=accepted.proposal.get("objective") if accepted else None,
                blockers=blockers,
                open_days=sum(not d["blocked"] for d in req["days"]))


def overview(db, athlete, now=None):
    now = now or datetime.now(timezone.utc)
    uid = athlete.id
    # The same deterministic evidence and guards used to generate a real proposal.
    data = ai_coach.evidence(db, athlete, [])
    today = strategy.parse_day(data["today"])
    zone = ZoneInfo(data["timezone"])
    start = weekly_plan.monday(today)
    today_start = datetime.combine(today, time.min, zone).astimezone(timezone.utc)
    tomorrow = datetime.combine(today + timedelta(days=1), time.min, zone).astimezone(timezone.utc)
    sync = intervals_access.freshness(db, uid, now)
    sync_status = sync["status"]
    _, profile_blockers = strategy.preparation(data)
    active = latest(db, SeasonStrategy, uid, "active")
    draft = latest(db, SeasonStrategy, uid, "draft")
    current = data["approved_strategy"]
    season = dict(active=review_view(active, stale=strategy.stale(active, data)) if active else None,
                  draft=review_view(draft, stale=strategy.stale(draft, data)) if draft else None,
                  block=next((b for b in active.proposal["blocks"] if b["start"] <= data["today"] <= b["end"]), None) if active else None)
    weeks = [weekly_state(db, uid, data, start+timedelta(days=i*7)) for i in range(2)]

    req, _, fp = adjustment.prepare(db, uid, data)
    accepted = latest(db, PlanAdjustment, uid, "accepted", start)
    adjust_draft = latest(db, PlanAdjustment, uid, "draft", start)
    receipt = accepted.proposal.get("review_receipt") if accepted else None
    reviewed = bool(receipt and receipt.get("signature") == review_signature(data, req))
    flags = req["signals"]
    review = dict(draft=review_view(adjust_draft, fp), accepted=review_view(accepted, stale=False),
                  verdict=accepted.proposal.get("verdict") if accepted else None,
                  rationale=accepted.proposal.get("rationale") if accepted else None,
                  follow_up=accepted.proposal.get("follow_up") if accepted else None,
                  reviewed_at=receipt.get("at") if receipt else None,
                  reviewed=reviewed, signals=flags[:20], signal_count=len(flags),
                  candidates=len(req["candidates"]))

    # Do not infer completion from an absent import. Include explicit rest only
    # if an accepted week covers the date and there are no live calendar entries.
    today_plans = list(db.scalars(select(PlannedSession).where(
        PlannedSession.athlete_id == uid, PlannedSession.planned_start_at >= today_start,
        PlannedSession.planned_start_at < tomorrow
    ).order_by(PlannedSession.planned_start_at, PlannedSession.id)))
    matches = {p: s for p, s in db.execute(select(SessionMatch.planned_session_id, SessionMatch.canonical_session_id)
                .where(SessionMatch.athlete_id == uid, SessionMatch.planned_session_id.in_([p.id for p in today_plans])))}
    ambiguous = set(db.scalars(select(SessionMatch.canonical_session_id).where(
        SessionMatch.athlete_id == uid, SessionMatch.canonical_session_id.in_(set(matches.values())))
        .group_by(SessionMatch.canonical_session_id).having(func.count() > 1)))
    plans = []
    for p in today_plans:
        status = ("ambiguous" if matches.get(p.id) in ambiguous else "matched" if p.id in matches else
                  (p.workout_structure or {}).get("outcome") or p.status)
        plans.append(dict(id=str(p.id), name=p.name, sport=p.sport, priority=p.priority,
                          seconds=p.planned_duration_s, status=status,
                          objective=p.notes, heat=bool((p.workout_structure or {}).get("heat"))))

    recent_rows = db.execute(select(CanonicalSession, SessionFeedback)
        .outerjoin(SessionFeedback, and_(SessionFeedback.canonical_session_id == CanonicalSession.id,
                                        SessionFeedback.athlete_id == uid))
        .where(CanonicalSession.athlete_id == uid,
               CanonicalSession.start_at >= today_start-timedelta(days=6),
               CanonicalSession.start_at <= now)
        .order_by(CanonicalSession.start_at.desc(), CanonicalSession.id)).all()
    # Optional feedback focuses only on latest actual or a recent matched KEY
    # workout, not an administrative obligation for every easy spin.
    key_ids = set(db.scalars(select(SessionMatch.canonical_session_id).join(
        PlannedSession, PlannedSession.id == SessionMatch.planned_session_id
    ).where(SessionMatch.athlete_id == uid, PlannedSession.athlete_id == uid,
            PlannedSession.priority == "KEY",
            SessionMatch.canonical_session_id.in_([s.id for s, _ in recent_rows]))))
    recent = []
    for s, f in recent_rows:
        has_report = bool(f and (f.rpe is not None or f.leg_fatigue is not None or (f.comment or "").strip()))
        recent.append(dict(id=str(s.id), day=aware(s.start_at).astimezone(zone).date(),
                           sport=s.sport, indoor=s.indoor, seconds=s.duration_s,
                           key=s.id in key_ids, feedback=has_report,
                           rpe=f.rpe if f else None, legs=f.leg_fatigue if f else None))
    feedback = next((r for i, r in enumerate(recent) if not r["feedback"] and (r["key"] or i == 0)), None)
    tests = data.get("performance_tests", {})
    candidates = [x for x in tests.get("ftp_candidates", []) if x["status"] in ("review_required", "custom_zones_review")]
    test_review = [s for s in tests.get("review_signals", []) if s["status"] == "review_due"]
    coach_enabled = bool(settings.openai_api_key.strip())

    # Ordered, explainable next steps. A signal is not a diagnosis.
    def action(kind, title, detail, **extra):
        return dict(kind=kind, title=title, detail=detail, **extra)

    if sync_status in ("error", "interrupted", "stale", "never"):
        next_action = action("sync", "Odśwież treningi", "Bez bieżącego importu ocena wykonania może być niepełna.")
    elif flags and not reviewed:
        next_action = action("adjustment", "Oceń reakcję na trening", f"{len(flags)} sygnały do interpretacji; nie zmieniają planu automatycznie.")
    elif profile_blockers:
        next_action = action("profile", "Uzupełnij cele i dostępność", profile_blockers[0])
    elif season["draft"]:
        next_action = action("season", "Przejrzyj strategię", "Sprawdź szkic lub wygeneruj go ponownie, jeśli dane się zmieniły.")
    elif not season["active"] or season["active"]["needs_review"]:
        next_action = action("season", "Ustal aktualną strategię", "Plan tygodniowy wymaga zatwierdzonego sezonu.")
    elif adjust_draft:
        next_action = action("adjustment", "Przejrzyj korektę", "Dopiero zatwierdzenie zmienia przyszłe jednostki.")
    elif candidates:
        next_action = action("tests", "Sprawdź propozycję FTP", "Porównaj wynik z aktualnym odniesieniem tego miernika.")
    elif feedback:
        next_action = action("report", "Omów ostatni ważny trening", "Jeśli odczucia wnoszą informację do decyzji, dopisz krótki raport.",
                             session_id=feedback["id"], day=feedback["day"])
    elif weeks[0]["draft"] or (not weeks[0]["accepted"] and not weeks[0]["blockers"]):
        next_action = action("weekly", "Przygotuj bieżący tydzień", "Sprawdź pozostałe dni i zatwierdź propozycję.", week=0)
    elif weeks[1]["draft"] or (today.weekday() >= 4 and not weeks[1]["accepted"] and not weeks[1]["blockers"]):
        next_action = action("weekly", "Przygotuj następny tydzień", "Oprzyj plan na dotychczasowej realizacji i celu bloku.", week=1)
    elif test_review:
        next_action = action("tests", "Rozważ ponowny test", "Termin zależy od gotowości i celu — nie od samego przypomnienia.")
    else:
        next_action = action("coach", "Przejdź do rozmowy z trenerem", "Brak nowego priorytetowego sygnału nie oznacza potwierdzenia gotowości.")
    return dict(today=data["today"], timezone=data["timezone"], sync=sync,
                coach=dict(configured=coach_enabled, model=settings.openai_model),
                profile_blockers=profile_blockers, season=season, weeks=weeks,
                review=review, today_plans=plans, recent=recent[:8],
                feedback=feedback, ftp_candidates=len(candidates),
                test_reviews=len(test_review), next_action=next_action,
                knowledge=dict(last_attempt=data["knowledge"]["last_attempt"],
                               enabled=data["knowledge"]["enabled"]),
                has_chat=bool(latest_chat(db, uid)))


def latest_chat(db, uid):
    return db.scalar(select(CoachTurn.id).where(CoachTurn.athlete_id == uid).limit(1))
