import json
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import chat, coaching, dev
from app.core.config import settings
from app.db.base import Base
from app.db.session import get_db
from app.services import ai_coach


NOTE = {"text": "Długie jazdy w soboty", "category": "preference",
        "since": "2025-01-01", "until": None}
ASK = {"question": "Wolę soboty", "share_context": True}


def response(proposal=NOTE):
    return {"status": "completed", "output": [{"type": "message", "content": [
        {"type": "output_text", "text": json.dumps({"answer": "Proponuję sobotę.",
                                                  "proposal": proposal})}]}]}


@pytest.fixture
def local(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    app = FastAPI()
    for module in (chat, coaching, dev):
        app.include_router(module.router)

    def database():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = database
    monkeypatch.setattr(settings, "openai_api_key", "test-secret")
    calls = []

    def post(url, **kwargs):
        assert url == "https://api.openai.com/v1/responses"
        calls.append(kwargs)
        return httpx.Response(200, request=httpx.Request("POST", url), json=response())

    monkeypatch.setattr(ai_coach.httpx, "post", post)
    with TestClient(app) as c:
        people = [{"athlete_id": c.post("/v1/dev/athletes", json={"display_name": n})
                   .json()["athlete_id"]} for n in ("A", "B")]
        yield c, *people, calls
    engine.dispose()


def test_no_credentials_or_consent(local, monkeypatch):
    c, a, _, calls = local
    assert c.post("/v1/chat", params=a, json={"question": "X"}).status_code == 422
    assert c.post("/v1/chat", params=a, json={**ASK, "share_context": False}).status_code == 422
    monkeypatch.setattr(settings, "openai_api_key", "")
    assert c.post("/v1/chat", params=a, json=ASK).status_code == 503
    assert not calls


def test_history_acceptance_and_clear(local):
    c, a, b, calls = local
    old = {**NOTE, "text": "EXPIRED", "until": "2025-01-02"}
    c.put("/v1/coaching", params=a, json={"revision": 0, "preferences": {
        "years": 18, "notes": [old]}}).raise_for_status()
    turn = c.post("/v1/chat", params=a, json=ASK).json()
    assert turn["state"] == "pending"
    assert c.get("/v1/coaching", params=a).json()["active_notes"] == []
    payload = calls[0]["json"]
    assert not payload["store"]
    assert payload["text"]["format"]["strict"]
    assert all(v not in payload["input"] for v in ("EXPIRED", "test-secret", a["athlete_id"]))
    assert json.loads(payload["input"])["context"]["preferences"]["years"] == 18
    url = "/v1/chat/" + turn["id"]
    assert c.patch(url, params=b, json={"action": "accept"}).status_code == 404
    assert c.get("/v1/chat", params=b).json()["turns"] == []
    assert c.patch(url, params=a, json={"action": "accept"}).json()["state"] == "accepted"
    assert c.patch(url, params=a, json={"action": "accept"}).status_code == 409
    c.post("/v1/chat", params=a, json=ASK).raise_for_status()
    data = json.loads(calls[-1]["json"]["input"])["context"]
    assert data["active_notes"] == [NOTE]
    assert data["conversation"][0]["question"] == ASK["question"]
    assert c.delete("/v1/chat", params=a).is_success
    assert c.get("/v1/chat", params=a).json()["turns"] == []
    assert c.get("/v1/coaching", params=a).json()["active_notes"] == [NOTE]


def test_rejection(local):
    c, a, _, _ = local
    turn = c.post("/v1/chat", params=a, json=ASK).json()
    url = "/v1/chat/" + turn["id"]
    assert c.patch(url, params=a, json={"action": "reject"}).is_success
    assert c.get("/v1/coaching", params=a).json()["revision"] == 0
    assert not c.get("/v1/chat", params=a).json()["context"]["conversation"]


@pytest.mark.parametrize("body", [
    {"status": "incomplete"}, {"status": "completed", "output": []},
    response({**NOTE, "until": "2020-01-01"}), response({**NOTE, "extra": "delete"}),
])
def test_bad_answer_does_not_change_history(local, monkeypatch, body):
    c, a, _, _ = local
    monkeypatch.setattr(ai_coach.httpx, "post", lambda url, **kw: httpx.Response(
        200, json=body, request=httpx.Request("POST", url)))
    assert c.post("/v1/chat", params=a, json=ASK).status_code == 502
    assert c.get("/v1/chat", params=a).json()["turns"] == []


def test_reports_link_to_same_day_ride_without_ids(local, monkeypatch):
    from datetime import datetime, timezone

    c, a, _, _ = local
    monkeypatch.setattr(settings, "openai_api_key", "")
    from app.models.entities import CanonicalSession, SessionFeedback

    db_gen = c.app.dependency_overrides[get_db]()
    db = next(db_gen)
    from uuid import UUID
    athlete = UUID(a["athlete_id"])
    for i in [1, 2]:
        ride = CanonicalSession(athlete_id=athlete, sport="Ride", fingerprint=str(i),
                                start_at=datetime.now(timezone.utc), duration_s=i*3600)
        db.add(ride)
        db.flush()
        db.add(SessionFeedback(athlete_id=athlete, canonical_session_id=ride.id, rpe=i))
    db.commit()
    db_gen.close()
    info = c.get("/v1/chat", params=a).json()["context"]
    assert len(info["sessions"]) == 2
    for report in info["history"]["reports"]:
        assert "session_id" not in report
        row = info["sessions"][report["session_number"] - 1]
        assert row["seconds"] == report["rpe"] * 3600
