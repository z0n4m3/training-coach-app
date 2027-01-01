from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import coaching, dev
from app.db.base import Base
from app.db.session import get_db
from app.models.entities import (
    Athlete, CanonicalSession, CoachingProfile, SessionFeedback, SportProfile, ZoneSet,
)
from app.services.coaching_context import context


@pytest.fixture
def local():
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    app = FastAPI()
    app.include_router(dev.router)
    app.include_router(coaching.router)

    def database():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = database
    with TestClient(app) as client:
        ids = [client.post("/v1/dev/athletes", json={"display_name": n}).json()["athlete_id"]
               for n in ("A", "B")]
        yield client, engine, ids
    engine.dispose()


def url(uid):
    return f"/v1/coaching?athlete_id={uid}"


def test_separate_profiles_conflict_and_removal(local):
    c, _, (a, b) = local
    assert c.get(url(uuid4())).status_code == 404
    assert c.get(url(a)).headers["cache-control"] == "no-store"
    body = {"revision": 0, "preferences": {
        "minutes": [0, None, 90, 0, 60, 300, 180],
        "aims": [{"name": "Ultra", "priority": "A", "target": "ukończyć"}],
        "notes": [{"category": "constraint", "text": "Podróż", "since": "2020-01-01"}],
    }}
    assert c.put(url(a), json=body).json()["revision"] == 1
    assert c.put(url(a), json=body).status_code == 409
    assert c.get(url(a)).json()["preferences"]["minutes"][:2] == [0, None]
    assert c.get(url(a)).json()["active_notes"][0]["text"] == "Podróż"
    assert c.get(url(b)).json()["active_notes"] == []
    removed = c.put(url(a), json={"revision": 1, "preferences": {}})
    assert removed.json()["preferences"]["notes"] == []
    body["revision"] = 1
    assert c.put(url(a), json=body).status_code == 409


@pytest.mark.parametrize("data", [
    {"minutes": [0] * 6}, {"minutes": [-1] * 7}, {"minutes": [True] * 7},
    {"notes": [{"category": "constraint", "text": "X",
                "since": "2026-03-04", "until": "2026-03-03"}]},
    {"aims": [{"name": "  ", "priority": "A", "target": "X"}]},
    {"ftp_w": 300},
])
def test_bad_input(local, data):
    c, _, (a, _) = local
    assert c.put(url(a), json={"revision": 0, "preferences": data}).status_code == 422


def test_dated_memory_history_and_effective_profiles(local):
    _, engine, (a, b) = local
    now = datetime(2026, 12, 31, 23, 30, tzinfo=timezone.utc)
    with Session(engine) as db:
        athlete = db.get(Athlete, UUID(a))
        db.add(CoachingProfile(athlete_id=athlete.id, revision=1, preferences={
            "notes": [{"category": "observation", "text": day, "since": day, "until": day}
                      for day in ["2026-12-31", "2027-01-01", "2027-01-02"]]}))
        for i, (owner, age) in enumerate([(a, 0), (a, 29), (b, 1), (a, -2)]):
            ride = CanonicalSession(athlete_id=UUID(owner), fingerprint=str(i),
                                    sport="Ride", duration_s=3600, start_at=now-timedelta(days=age))
            db.add(ride)
            db.flush()
            db.add(SessionFeedback(athlete_id=UUID(owner), canonical_session_id=ride.id, rpe=0))
        for env, ftp in [("indoor", 230), ("outdoor", 253)]:
            p = SportProfile(athlete_id=athlete.id, sport="cycling", profile_key=env,
                             context=env, environment=env)
            db.add(p)
            db.flush()
            for age, watts in [(2, 200), (1, ftp), (-1, 350)]:
                db.add(ZoneSet(athlete_id=athlete.id, sport_profile_id=p.id,
                               effective_from=now-timedelta(days=age), ftp_w=watts))
        db.commit()
        result = context(db, athlete, now)
        assert [x.text for x in result["active_notes"]] == ["2027-01-01"]
        assert result["history"]["seconds"] == 3600
        assert result["history"]["trailing_7d"][-1]["sports"]["Ride"]["seconds"] == 3600
        assert result["history"]["trailing_7d"][-1]["sports"]["Ride"]["mean_rpe"] == 0
        assert all(not item["sports"] for item in result["history"]["trailing_7d"][:-1])
        assert result["history"]["reports"][0]["rpe"] == 0
        assert sorted(z["ftp_w"] for z in result["zones"]) == [230, 253]


def test_upcoming_plans_grouped_by_local_day(local):
    from app.models.entities import PlannedSession
    from app.services.calendar_service import planning_week

    _, engine, (a, _) = local
    now = datetime(2026, 12, 31, 23, 30, tzinfo=timezone.utc)
    with Session(engine) as db:
        athlete = db.get(Athlete, UUID(a))
        week = planning_week(db, athlete.id, now.date())
        for seconds, delay, outcome in [(3600, 0, None), (600, 1, None), (None, 2, None),
                                        (7200, 3, "skipped"), (900, 4, "replacement")]:
            db.add(PlannedSession(athlete_id=athlete.id, training_week_id=week.id,
                                  planned_start_at=now+timedelta(hours=delay), name="END",
                                  planned_duration_s=seconds, workout_structure={"outcome": outcome}))
        db.commit()
        schedule = context(db, athlete, now)["schedule"]
        assert len(schedule) == 1
        assert schedule[0]["day"].isoformat() == "2027-01-01"
        assert schedule[0]["seconds"] == 4200
        assert schedule[0]["missing"] == 1
