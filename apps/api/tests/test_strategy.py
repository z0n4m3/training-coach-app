from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import coaching, dev, strategy, chat
from app.db.base import Base
from app.db.session import get_db
from app.core.config import settings
from app.services import ai_coach
from app.services.strategy import Strategy


@pytest.fixture
def local():
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    app = FastAPI()
    app.include_router(dev.router)
    app.include_router(coaching.router)
    app.include_router(strategy.router)
    app.include_router(chat.router)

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


def fake(data, request, *args):
    return Strategy.model_validate({
        "approach": "Baza tlenowa", "reasoning": "Długi dystans",
        "limitations": [], "questions": [], "testing_reason": "Brak danych",
        "assessments": [{"index": 0, "verdict": "ambitious",
                         "demands": "Wytrzymałość", "reason": "Długi start"}],
        "blocks": [{"name": "Baza", "start": request["start"], "end": request["end"],
                    "objective": "Regularność", "checkpoint": "Trzy jazdy"}],
        "tests": []})


@pytest.fixture
def ready(local, monkeypatch):
    client, _, (uid, other) = local
    monkeypatch.setattr(settings, "openai_api_key", "test-only")
    monkeypatch.setattr(ai_coach, "structured", fake)
    end = (datetime.now(timezone.utc).date() + timedelta(days=60)).isoformat()
    prefs = {"minutes": [90]*7, "aims": [
        {"name": "Ultra", "priority": "A", "target": "Finisz", "day": end}]}
    endpoint = f"/v1/strategy?athlete_id={uid}"
    assert client.post(endpoint, json={"share_context": True}).status_code == 422
    assert client.put(url(uid), json={"revision": 0, "preferences": prefs}).is_success
    return client, uid, other, endpoint, prefs


def test_strategy_lifecycle(ready):
    c, uid, other, endpoint, prefs = ready

    def active():
        return c.get(f"/v1/chat?athlete_id={uid}").json()["context"]["approved_strategy"]

    def generate():
        draft = c.post(endpoint, json={"share_context": True}).json()
        assert draft["proposal"]["assessments"][0]["verdict"] == "unknown"
        return "/v1/strategy/" + draft["id"] + "?athlete_id="

    accept = {"action": "accept"}
    assert c.post(endpoint, json={"share_context": False}).status_code == 422
    path = generate()
    assert active() is None
    assert c.patch(path + other, json=accept).status_code == 404
    assert c.patch(path + uid, json=accept).json()["state"] == "active"
    assert c.patch(path + uid, json=accept).status_code == 409
    assert not active()["needs_review"]
    assert c.patch(generate() + uid, json={"action": "reject"}).is_success
    assert len(c.get(endpoint).json()["versions"]) == 1
    assert c.patch(generate() + uid, json=accept).is_success
    assert len(c.get(endpoint).json()["versions"]) == 1
    path = generate()
    prefs["aims"][0]["target"] = "Podium"
    assert c.put(url(uid), json={"revision": 1, "preferences": prefs}).is_success
    assert active()["needs_review"]
    assert c.patch(path + uid, json=accept).status_code == 409


@pytest.mark.parametrize("error", ["gap", "race", "missing"])
def test_invalid_proposal(ready, monkeypatch, error):
    c, _, _, endpoint, _ = ready

    def invalid(data, request, *args):
        plan = fake(data, request).model_dump()
        if error == "gap":
            plan["blocks"][0]["start"] = request["end"]
        elif error == "race":
            plan["tests"] = [{"day": request["end"], "name": "FTP",
                              "protocol": "20 min", "decision": "Ocena"}]
        else:
            plan["assessments"] = []
        return Strategy.model_validate(plan)

    monkeypatch.setattr(ai_coach, "structured", invalid)
    assert c.post(endpoint, json={"share_context": True}).status_code == 502
    assert not c.get(endpoint).json()["versions"]
