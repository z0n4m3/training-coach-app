from datetime import datetime
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import calendar, dev
from app.db.base import Base
from app.db.session import get_db
from app.models.entities import CanonicalSession, SessionMatch, TrainingWeek


@pytest.fixture
def local():
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    app = FastAPI()
    app.include_router(calendar.router)
    app.include_router(dev.router)

    def database():
        with Session(engine, autoflush=False) as db:
            yield db

    app.dependency_overrides[get_db] = database
    with TestClient(app) as client:
        profile = client.post("/v1/dev/athletes", json={"display_name": "A"}).json()
        yield client, engine, profile["athlete_id"]
    engine.dispose()


URL = "/v1/calendar"
WINDOW = {"start": "2026-03-23T00:00:00+01:00", "end": "2026-03-30T00:00:00+02:00"}
ENTRY = {"planned_start_at": "2026-03-23T00:15:00+01:00", "name": "END",
         "priority": "KEY", "planned_duration_s": 7200}


def test_calendar_dst_week_and_scope(local):
    client, engine, athlete = local
    for start in [ENTRY["planned_start_at"], "2026-03-29T23:59:00+02:00", WINDOW["end"]]:
        response = client.post(URL, params={"athlete_id": athlete},
                               json={**ENTRY, "planned_start_at": start})
        assert response.status_code == 201
    with Session(engine) as db:
        assert len(db.scalars(select(TrainingWeek)).all()) == 2
    params = {**WINDOW, "athlete_id": athlete}
    rows = client.get(URL, params=params).json()["plans"]
    assert len(rows) == 2
    assert rows[0]["training_week_id"] == rows[1]["training_week_id"]
    other = client.post("/v1/dev/athletes", json={"display_name": "B"}).json()
    params["athlete_id"] = other["athlete_id"]
    assert client.get(URL, params=params).json() == {"plans": [], "sessions": [], "sports": []}


def test_matched_half_duration_and_unmatched_ride(local):
    client, engine, athlete = local
    created = client.post(URL, params={"athlete_id": athlete}, json=ENTRY).json()
    with Session(engine) as db:
        for i in range(2):
            ride = CanonicalSession(athlete_id=UUID(athlete), fingerprint=str(i),
                                    sport="cycling", duration_s=3600,
                                    start_at=datetime(2026, 3, 23, 8+i))
            db.add(ride)
            db.flush()
            if i == 0:
                db.add(SessionMatch(athlete_id=UUID(athlete),
                                    planned_session_id=UUID(created["id"]),
                                    canonical_session_id=ride.id))
        db.commit()
    data = client.get(URL, params={**WINDOW, "athlete_id": athlete}).json()
    plan, = data["plans"]
    assert plan["actual_s"] == 3600 and plan["planned_duration_s"] == 7200
    assert data["sessions"][0]["plan_id"] is None
    assert data["sessions"][1]["id"] == plan["actual_id"]


def test_bad_entry_rolls_back_calendar(local):
    client, engine, athlete = local
    params = {"athlete_id": athlete}
    response = client.post(URL, params=params, json={**ENTRY, "training_setup_id": str(uuid4())})
    assert response.status_code == 404
    with Session(engine) as db:
        assert db.scalar(select(TrainingWeek)) is None
    assert client.post(URL, params=params, json={**ENTRY, "planned_start_at": "2026-03-23T09:00"}).status_code == 422
    assert client.get(URL, params={**params, **WINDOW, "end": WINDOW["start"]}).status_code == 422


def test_calendar_change_move_declare_and_remove(local):
    client, engine, athlete = local
    params = {"athlete_id": athlete}
    entry = {
        **ENTRY,
        "workout_structure": {
            "editor": "coach-v3", "flexible_time": True, "type": "intervals",
            "steps": [{"type": "work", "duration_s": 7200}],
        },
        "targets": {"rpe": {"min": 2, "max": 4}},
    }
    original = client.post(URL, params=params, json=entry).json()
    path = URL + "/" + original["id"]
    other = client.post("/v1/dev/athletes", json={"display_name": "B"}).json()
    assert client.delete(path, params={"athlete_id": other["athlete_id"]}).status_code == 404
    assert client.put(path, params=params, json={**entry, "planned_duration_s": 1}).status_code == 422
    updated = client.put(path, params=params, json={
        **entry, "name": "Tempo", "planned_start_at": "2025-03-19T12:00:00+01:00",
    }).json()
    assert updated["name"] == "Tempo"
    assert updated["training_week_id"] != original["training_week_id"]
    assert client.get(URL, params={**params, **WINDOW}).json()["plans"] == []
    for outcome in ("skipped", "replacement", "unknown"):
        response = client.patch(path, params={**params, "outcome": outcome})
        assert response.json()["workout_structure"]["outcome"] == outcome
    assert client.delete(path, params=params).is_success
    assert client.delete(path, params=params).status_code == 404


def test_flexible_time_does_not_change_match():
    from datetime import date
    from zoneinfo import ZoneInfo
    from app.models.entities import PlannedSession
    from app.services.session_matcher import SessionMatcher

    week = TrainingWeek(start_date=date(2026, 3, 23), end_date=date(2026, 3, 29))
    plan = PlannedSession(planned_start_at=datetime(2026, 3, 24, 12),
                          sport="cycling", planned_duration_s=3600,
                          workout_structure={"flexible_time": True})
    for hour in (5, 12, 21):
        ride = CanonicalSession(sport="Ride", start_at=datetime(2026, 3, 24, hour), duration_s=3600)
        score, evidence = SessionMatcher._score(
            plan=plan, canonical=ride, week=week, athlete_zone=ZoneInfo("Europe/Warsaw"))
        assert score == 1
        assert evidence["weights"]["clock"] == 0
        assert evidence["clock_score"] is None
