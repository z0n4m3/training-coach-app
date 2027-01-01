"""Contract-level smoke test of the actual application routes, not replaced services.

In CI rerun against migrated PostgreSQL using WORKFLOW_USE_POSTGRES=1.
HTTP responses from both external providers are controlled and never paid.
"""
import json
import os
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.models.entities import Athlete, CanonicalSession, PlannedSession, SessionMatch, User, ZoneSet
from app.services import ai_coach
from test_adjustment import fake as adjust_fake
from test_strategy import fake as season_fake
from test_weekly_plan import week_fake
from test_sync_service import payload

ZONE = ZoneInfo("Europe/Warsaw")


@pytest.fixture
def live(monkeypatch):
    pg = os.environ.get("WORKFLOW_USE_POSTGRES") == "1"
    if pg:
        engine = create_engine(settings.database_url)
    else:
        engine = create_engine("sqlite://", poolclass=StaticPool,
                               connect_args={"check_same_thread": False})
        Base.metadata.create_all(engine)
    owned = []
    def database():
        with Session(engine) as db:
            yield db
    app.dependency_overrides[get_db] = database
    monkeypatch.setattr(settings, "openai_api_key", "mock-openai")
    monkeypatch.setattr(settings, "intervals_api_key", "mock-intervals")
    monkeypatch.setattr(settings, "research_enabled", False)
    monkeypatch.setattr(settings, "intervals_local_athlete_id", "")
    today = datetime.now(ZONE).date()
    # Actual session yesterday; matching works independently of week rollover.
    started = datetime.combine(today-timedelta(days=1), datetime.min.time(), ZONE)+timedelta(hours=12)
    suffix = uuid4().hex[:8]
    records = [payload("garmin.json"), payload("mywhoosh.json")]
    for i, record in enumerate(records):
        record.update(id=f"sample-{suffix}-{i}", start_date=(started+timedelta(seconds=i*25)).isoformat(),
                      elapsed_time=4200)
    io = {"get": [], "post": [], "fail_intervals": False}
    def fake_get(url, **kwargs):
        io["get"].append(url)
        assert url.startswith(settings.intervals_base_url), url
        req = httpx.Request("GET", url)
        if io["fail_intervals"]:
            return httpx.Response(403, request=req)
        if url.endswith("/activities"):
            return httpx.Response(200, request=req, json=records)
        assert url.endswith("/streams.json"), url
        return httpx.Response(200, request=req, json=[
            {"type": "time", "data": list(range(4200))},
            {"type": "watts", "data": [200]*4200},
            {"type": "heartrate", "data": [144]*4200},
            {"type": "cadence", "data": [90]*4200},
        ])
    def fake_post(url, **kwargs):
        assert url == "https://api.openai.com/v1/responses"
        body = kwargs["json"]
        assert body["store"] is False and body["text"]["format"]["strict"]
        assert "mock-intervals" not in body["input"] and "mock-openai" not in body["input"]
        parsed = json.loads(body["input"])
        key = body["text"]["format"]["name"]
        io["post"].append((key, parsed))
        data, request = parsed["context"], parsed["message"]
        if key == "season_strategy":
            value = season_fake(data, request).model_dump()
        elif key == "weekly_plan":
            value = week_fake(data, request).model_dump()
        elif key == "plan_adjustment":
            value = adjust_fake(data, request).model_dump()
        elif key == "coach_reply":
            value = {"answer": "Sprawdź odczucia i rozważ ograniczenie obciążenia.",
                     "proposal": {"text":"Nogi cięższe po sesji", "category":"observation",
                                  "since":data["today"], "until":data["today"]}}
        else:
            raise AssertionError(key)
        req = httpx.Request("POST", url)
        return httpx.Response(200, request=req, json={"status": "completed", "output": [
            {"type":"message", "content":[{"type":"output_text", "text":json.dumps(value)}]}
        ]})
    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(httpx, "post", fake_post)
    with TestClient(app) as c:
        def make():
            uid = c.post("/v1/dev/athletes", json={"display_name":"Workflow smoke",
                         "timezone":"Europe/Warsaw"}).raise_for_status().json()["athlete_id"]
            with Session(engine) as db:
                owned.append(db.get(Athlete, UUID(uid)).user_id)
            return uid
        uid, other = make(), make()
        monkeypatch.setattr(settings, "intervals_local_athlete_id", uid)
        yield c, engine, uid, other, today, started, io
    app.dependency_overrides.pop(get_db, None)
    if pg:
        with Session(engine) as db:
            db.execute(delete(User).where(User.id.in_(owned)))
            db.commit()
    engine.dispose()


def test_full_coaching_cycle(live):
    c, db_engine, uid, other, today, started, io = live
    def url(path, who=uid, **params):
        query = "&".join(str(k)+"="+str(v) for k,v in params.items())
        return "/v1/"+path+"?athlete_id="+who+("&"+query if query else "")
    def get(path, **kw):
        return c.get(url(path, **kw)).raise_for_status().json()
    def post(path, body=None, **kw):
        return c.post(url(path, **kw), json=body).raise_for_status().json()
    def accept(path, row):
        return c.patch(url(path+"/"+row["id"]), json={"action":"accept"}).raise_for_status().json()

    assert c.get("/health").json()["stage"] == "MVP11"
    assert get("workflow")["sync"]["status"] == "never"
    assert not io["get"] and not io["post"]  # command center is cost/network free
    assert c.post(url("sync/intervals", who=other), json={}).status_code==400
    assert get("workflow", who=other)["sync"]["status"]=="profile_unbound"
    assert not io["get"]
    c.put(url("coaching"), json={"revision":0, "preferences":{
        "minutes":[180]*7, "aims":[{"name":"Ultra 900", "priority":"A", "target":"Finisz",
                                   "day":str(today+timedelta(days=60))}]
    }}).raise_for_status()
    # A previous planned KEY ride, linked later on import; no manual match.
    old = post("calendar", {"name":"Tempo kontrolne","sport":"cycling","priority":"KEY",
                            "planned_start_at":started.isoformat(),"planned_duration_s":4200,
                            "targets":{"rpe":{"min":2,"max":4}}})
    empty = get("workflow")
    assert empty["season"]["active"] is None
    # Provider transport + mapper + canonical merge + matcher + quality analysis.
    result = post("sync/intervals", days=30, include_quality="true")
    assert result["source_activities"]==2 and result["canonical_sessions"]==1
    assert result["quality"]["available"]==1
    result2 = post("sync/intervals", days=30, include_quality="true")
    assert result2["canonical_sessions"]==1
    wf = get("workflow")
    assert wf["sync"]["status"]=="fresh"
    assert len(wf["recent"])==1 and wf["recent"][0]["key"]
    session_id = wf["recent"][0]["id"]
    details = get("sessions/"+session_id)
    assert details["quality"]["status"]=="available" and len(details["sources"])==2
    assert get("calendar", start=started.date().isoformat()+"T00:00:00Z",
               end=(started.date()+timedelta(days=1)).isoformat()+"T00:00:00Z")["plans"][0]["actual_id"]==session_id
    # Season and current week are drafts before acceptance.
    strategy = post("strategy", {"share_context":True})
    assert get("workflow")["season"]["draft"]["id"]==strategy["id"]
    assert get("workflow")["season"]["active"] is None
    accept("strategy",strategy)
    assert get("workflow")["season"]["active"]["id"]==strategy["id"]
    plan = post("weekly-plan", {"share_context":True}, week=0)
    assert get("workflow")["weeks"][0]["draft"]["id"]==plan["id"]
    accept("weekly-plan", plan)
    assert get("workflow")["weeks"][0]["accepted"]["id"]==plan["id"]
    # Feedback -> deterministic signals -> paid chat with explicit consent.
    c.patch(url("sessions/"+session_id+"/feedback"), json={"rpe":7,"leg_fatigue":4,
        "comment":"Nogi ciężkie"}).raise_for_status()
    wf=get("workflow")
    assert wf["review"]["signal_count"]>=2
    assert wf["next_action"]["kind"]=="adjustment"
    turn=post("chat",{"question":"Brakuje mi dynamiki po sesji","share_context":True})
    assert io["post"][-1][1]["context"]["sessions"][0]["quality"]["status"]=="available"
    accept("chat",turn)
    # A short observation must not invalidate an otherwise current season.
    assert not get("workflow")["season"]["active"]["needs_review"]
    remarks="Materiał z rozmowy: "+turn["question"]+"; "+turn["answer"]
    draft=post("adjustment",{"share_context":True,"remarks":remarks})
    assert io["post"][-1][1]["message"]["remarks"]==remarks
    assert get("workflow")["review"]["draft"]["id"]==draft["id"]
    accept("adjustment",draft)
    reviewed=get("workflow")["review"]
    assert reviewed["reviewed"] and reviewed["accepted"]["id"]==draft["id"]
    assert reviewed["signal_count"]>=2
    assert get("adjustment/signals")["reviewed"]
    with Session(db_engine) as db:
        match=db.scalar(select(SessionMatch).where(SessionMatch.athlete_id==UUID(uid)))
        assert str(match.planned_session_id)==old["id"]
        assert db.get(PlannedSession,UUID(old["id"])).name=="Tempo kontrolne"
        assert len(db.scalars(select(CanonicalSession).where(CanonicalSession.athlete_id==UUID(uid))).all())==1
    c.patch(url("sessions/"+session_id+"/feedback"), json={"comment":"Nowa obserwacja: lepsza regeneracja"}).raise_for_status()
    assert not get("workflow")["review"]["reviewed"]
    assert not get("adjustment/signals")["reviewed"]
    # Tests -> proposal -> approved source-specific FTP -> changed strategy reference.
    device=post("cycling/equipment/devices",{"athlete_id":uid,"name":"Meter test","category":"power_meter",
                                             "mobility":"movable","capabilities":{"power_measurement":True}})
    test=post("test-lab/results",{"athlete_id":uid,"protocol":"ftp20-v1","environment":"indoor",
        "discipline":"road","tested_at":started.isoformat(),"body_mass_kg":75,"source_confirmed":True,
        "protocol_completed":True,"comparable_conditions":True,
        "observations":[{"power_source_id":device["id"],"power20_w":260}]})
    assert get("workflow")["ftp_candidates"]==1
    proposal=post("test-lab/proposals",{"athlete_id":uid,"test_id":test["id"],"power_source_id":device["id"]})
    with Session(db_engine) as db:
        assert not db.scalars(select(ZoneSet).where(ZoneSet.athlete_id==UUID(uid))).all()
    post("test-lab/proposals/"+proposal["id"],{"athlete_id":uid,"action":"approve","confirmed":True})
    assert get("workflow")["ftp_candidates"]==0
    assert get("workflow")["season"]["active"]["needs_review"]
    with Session(db_engine) as db:
        assert db.scalar(select(ZoneSet.ftp_w).where(ZoneSet.athlete_id==UUID(uid)))==247
    # Failed provider refresh never deletes the last successful import.
    last=get("workflow")["sync"]["last_success"]
    io["fail_intervals"]=True
    assert c.post(url("sync/intervals")).status_code==502
    state=get("workflow")
    assert state["sync"]["status"]=="error" and state["sync"]["last_success"]==last
    assert state["next_action"]["kind"]=="sync"
    assert len(state["recent"])==1
    other_state=get("workflow",who=other)
    assert not other_state["recent"] and not other_state["today_plans"] and not other_state["season"]["active"]


def test_read_only_workflow_and_unconfigured(live, monkeypatch):
    c, _, uid, other, _, _, io = live
    monkeypatch.setattr(settings, "intervals_api_key", "")
    monkeypatch.setattr(settings, "openai_api_key", "")
    d=c.get("/v1/workflow",params={"athlete_id":uid}).raise_for_status().json()
    assert d["sync"]["status"]=="not_configured" and not d["coach"]["configured"]
    assert d["next_action"]["kind"]=="profile"
    assert c.get("/v1/workflow",params={"athlete_id":str(uuid4())}).status_code==404
    assert not io["get"] and not io["post"]

def test_ambiguous_historical_links_do_not_double_count(live):
    c, engine, uid, _, today, started, io = live
    a = {"athlete_id": uid}
    first = c.post("/v1/calendar", params=a, json={
        "name":"Tempo pierwsze","sport":"cycling","priority":"KEY",
        "planned_start_at":started.isoformat(),"planned_duration_s":4200}).raise_for_status().json()
    c.post("/v1/sync/intervals", params=a).raise_for_status()
    second = c.post("/v1/calendar", params=a, json={
        "name":"Tempo drugie","sport":"cycling","priority":"KEY",
        "planned_start_at":started.isoformat(),"planned_duration_s":4200}).raise_for_status().json()
    with Session(engine) as db:
        ride = db.scalar(select(CanonicalSession).where(CanonicalSession.athlete_id==UUID(uid)))
        db.add(SessionMatch(athlete_id=UUID(uid), canonical_session_id=ride.id, planned_session_id=UUID(second["id"]),
                            match_method="auto", manual_override=False))
        db.commit()
    data=c.get("/v1/chat",params=a).raise_for_status().json()["context"]
    assert len(data["sessions"])==1 and data["sessions"][0]["match_ambiguous"]
    assert "matched_plan" not in data["sessions"][0] and data["history"]["count"]==1
    calendar=c.get("/v1/calendar",params={**a,"start":(started-timedelta(hours=6)).isoformat(),
                   "end":(started+timedelta(hours=6)).isoformat()}).raise_for_status().json()
    assert len(calendar["sessions"])==1 and calendar["sessions"][0]["match_ambiguous"]
    assert all(p["match_ambiguous"] for p in calendar["plans"])


def test_readiness_is_distinct_from_liveness(monkeypatch):
    from app.db import session as db_session
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread":False})
    monkeypatch.setattr(db_session, "engine", engine)
    with TestClient(app) as c:
        assert c.get("/health").status_code==200
        assert c.get("/ready").status_code==503
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE alembic_version(version_num TEXT NOT NULL)")
            conn.exec_driver_sql("INSERT INTO alembic_version VALUES ('0020_session_quality')")
        assert c.get("/ready").json()["status"]=="migration_required"
        with engine.begin() as conn:
            conn.exec_driver_sql("UPDATE alembic_version SET version_num='0021_test_lab_capture'")
        assert c.get("/ready").json()=={"status":"ready","schema":"0021_test_lab_capture"}
    engine.dispose()
