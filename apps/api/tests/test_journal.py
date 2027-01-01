import json
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import dev, sessions, sync
from app.clients.intervals import IntervalsClient
from app.core.config import settings
from app.db.base import Base
from app.db.session import get_db


def test_local_journal_roundtrip(monkeypatch):
    engine = create_engine(
        "sqlite://", poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(engine)

    def database():
        with Session(engine, autoflush=False) as db:
            yield db

    app = FastAPI()
    for module in (dev, sessions, sync):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = database
    client = TestClient(app)
    fixture = Path(__file__).parent / "fixtures" / "garmin.json"
    monkeypatch.setattr(settings, "intervals_api_key", "test-only")
    monkeypatch.setattr(IntervalsClient, "list_activities",
                        lambda *args: [json.loads(fixture.read_text())])
    profiles = "/v1/dev/athletes"
    assert client.get(profiles).json() == []
    profile = client.post(profiles, json={"display_name": "Test"}).json()
    assert client.get(profiles).json() == [profile]
    params = {"athlete_id": profile["athlete_id"]}
    for _ in range(2):
        assert client.post("/v1/sync/intervals", params=params).status_code == 200
    rows = client.get("/v1/sessions", params=params).json()["items"]
    assert len(rows) == 1
    url = "/v1/sessions/" + rows[0]["id"]
    feedback = {"rpe": 3, "leg_fatigue": 0, "comment": "Lekko"}
    assert client.patch(url + "/feedback", params=params, json=feedback).is_success
    detail = client.get(url, params=params).json()
    assert detail["sources"][0]["name"] == "Indoor Tempo"
    for key, value in feedback.items():
        assert detail["feedback"][key] == value
