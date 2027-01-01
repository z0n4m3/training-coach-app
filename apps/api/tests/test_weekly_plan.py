from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import calendar, weekly_plan
from app.core.config import settings
from app.models.entities import PlannedSession, WeeklyPlan
from app.services import ai_coach
from app.services.plan_service import PlanService
from app.services.weekly_plan import Proposal, session, Workout
from test_strategy import fake as season_fake

from app.api.routes import coaching, dev, strategy, chat
from app.db.base import Base
from app.db.session import get_db
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool


@pytest.fixture
def local():
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    app = FastAPI()
    for route in (dev, coaching, strategy, chat, calendar, weekly_plan):
        app.include_router(route.router)

    def database():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = database
    with TestClient(app) as client:
        ids = [client.post("/v1/dev/athletes", json={"display_name": n,
                "timezone": "Europe/Warsaw"}).json()["athlete_id"] for n in ("A", "B")]
        yield client, engine, ids
    engine.dispose()


def workout(**kwargs):
    return dict(name="Tempo", sport="cycling", environment="indoor", priority="KEY",
                minutes=60, objective="Równe tempo", notes="Kontrola RPE",
                checkpoint="Zapisz odczucia", adjustment="Skróć przy zmęczeniu",
                rpe={"min": 3, "max": 5}, work_rpe={"min": 4, "max": 5}, heat=None, power=None, hr=None, cadence=None,
                intervals=dict(warmup=15,repetitions=3,work=10,recovery=3,cooldown=9),
                ) | kwargs


def week_fake(data, request, *args):
    return Proposal.model_validate(dict(
        objective="Regularność", reasoning="Kontrola reakcji",
        adjustment="Skróć czas w razie nadmiernego zmęczenia", questions=[], evidence_ids=[],
        days=[dict(day=d["day"], reason="Plan" if not d["blocked"] else "Zarezerwowany",
                   sessions=[] if d["blocked"] else [workout()]) for d in request["days"]]))


@pytest.fixture
def ready(local, monkeypatch):
    client, engine, (uid, other) = local
    monkeypatch.setattr(settings, "openai_api_key", "test-only")
    monkeypatch.setattr(ai_coach, "structured", season_fake)
    end = (datetime.now(timezone.utc).date() + timedelta(days=60)).isoformat()
    prefs = {"minutes": [90]*6+[0], "aims": [
        {"name": "Ultra", "priority": "A", "target": "Finisz", "day": end}]}
    endpoint = f"/v1/weekly-plan?athlete_id={uid}"
    assert client.post(endpoint, json={"share_context": True}).status_code == 422
    assert client.put(f"/v1/coaching?athlete_id={uid}", json={"revision":0,"preferences":prefs}).is_success
    result = client.post(f"/v1/strategy?athlete_id={uid}",json={"share_context":True})
    assert result.is_success, result.text
    assert client.patch(f"/v1/strategy/{result.json()['id']}?athlete_id={uid}",json={"action":"accept"}).is_success
    monkeypatch.setattr(ai_coach, "structured", week_fake)
    data = client.get(endpoint).json()
    assert not data["blockers"], data
    yield client, engine, uid, other, endpoint, data, prefs


def review_url(draft, uid):
    return f"/v1/weekly-plan/{draft['id']}?athlete_id={uid}"


def generate(c, endpoint):
    r = c.post(endpoint,json={"share_context":True})
    assert r.is_success, r.text
    return r.json()


def calendar_row(c, uid, day):
    return c.post(f"/v1/calendar?athlete_id={uid}",json={
        "planned_start_at":day+"T12:00:00+01:00","name":"Mój trening",
        "planned_duration_s":1200,"sport":"strength","priority":"SUPPORT"})


def test_lifecycle_and_existing(ready):
    c, engine, uid, other, endpoint, data, _ = ready
    day=data["days"][0]["day"]
    assert calendar_row(c, uid, day).is_success
    assert c.post(endpoint,json={"share_context":False}).status_code==422
    draft=generate(c,endpoint)
    assert draft["proposal"]["days"][0]["sessions"][0]["name"] == "Tempo"
    assert c.get(endpoint).json()["days"][0]["remaining_minutes"] == 70
    assert draft["proposal"]["days"][-1]["sessions"] == []
    with Session(engine) as db:
        assert len(db.scalars(select(PlannedSession)).all()) == 1
    assert c.patch(review_url(draft,other),json={"action":"accept"}).status_code==404
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).is_success
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).status_code==409
    with Session(engine) as db:
        rows=db.scalars(select(PlannedSession)).all()
        assert len(rows)==7
        originals=[r for r in rows if r.name=="Mój trening"]
        assert len(originals)==1
        for row in rows:
            if row.name=="Tempo":
                assert row.workout_structure["flexible_time"]
                assert sum(s["duration_s"] for s in row.workout_structure["steps"])==3600
                assert row.workout_structure["weekly_plan_id"]==draft["id"]
                assert row.planned_distance_m is None
                assert "Równe tempo" in row.notes
    assert c.get(endpoint).json()["accepted"]["id"]==draft["id"]
    evidence=c.get(f"/v1/chat?athlete_id={uid}").json()["context"]
    assert evidence["approved_weeks"][0]["objective"]=="Regularność"
    assert c.get(f"/v1/weekly-plan?athlete_id={other}").json()["accepted"] is None


def test_stale_reject_and_regenerate(ready):
    c, _, uid, _, endpoint, data, prefs=ready
    a=generate(c,endpoint)
    b=generate(c,endpoint)
    assert c.patch(review_url(a,uid),json={"action":"accept"}).status_code==409
    assert c.patch(review_url(b,uid),json={"action":"reject"}).is_success
    draft=generate(c,endpoint)
    assert calendar_row(c,uid,data["days"][1]["day"]).is_success
    assert c.get(endpoint).json()["draft"]["needs_review"]
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).status_code==409
    draft=generate(c,endpoint)
    prefs["minutes"][0]=30
    assert c.put(f"/v1/coaching?athlete_id={uid}",json={"revision":1,"preferences":prefs}).is_success
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).status_code==409


@pytest.mark.parametrize("error", ["overbooked","blocked","wrong_day","bad_steps","no_ftp","rpm","duplicate","existing_duplicate","remaining"])
def test_invalid_proposal(ready,monkeypatch,error):
    c,engine,uid,_,endpoint,data,_=ready

    if error in ("existing_duplicate","remaining"):
        assert calendar_row(c,uid,data["days"][0]["day"]).is_success

    def fake(data,request,*args):
        p=week_fake(data,request).model_dump()
        w=p["days"][0]["sessions"][0]
        if error=="overbooked":
            p["days"][0]["sessions"]=[w,dict(w,name="Drugi")]
        elif error=="blocked":
            p["days"][-1]["sessions"]=[w]
        elif error=="wrong_day":
            p["days"][0]["day"]=p["days"][1]["day"]
        elif error=="bad_steps":
            w["intervals"]["warmup"]+=1
        elif error=="no_ftp":
            w["power"]={"min":60,"max":70}
        elif error=="rpm":
            w["cadence"]={"min_rpm":100,"max_rpm":40,"intent":"custom"}
        elif error == "existing_duplicate":
            w.update(workout(name="Mój trening",sport="strength",environment=None,intervals=None,work_rpe=None))
        elif error == "remaining":
            w.update(workout(minutes=75,intervals=None,work_rpe=None))
        else:
            p["days"][0]["sessions"]=[dict(w,minutes=30,intervals=None,work_rpe=None),dict(w,minutes=30,intervals=None,work_rpe=None)]
        return Proposal.model_validate(p)

    monkeypatch.setattr(ai_coach,"structured",fake)
    assert c.post(endpoint,json={"share_context":True}).status_code==502
    with Session(engine) as db:
        assert not db.scalars(select(WeeklyPlan)).all()
        assert len(db.scalars(select(PlannedSession)).all()) == (1 if error in ("existing_duplicate","remaining") else 0)


def test_atomic_approval(ready,monkeypatch):
    c,engine,uid,_,endpoint,data,_=ready
    draft=generate(c,endpoint)
    original=PlanService.create_planned_session
    count=0

    def fail(self,*args,**kwargs):
        nonlocal count
        count+=1
        if count==2:
            raise ValueError("Simulated calendar conflict")
        return original(self,*args,**kwargs)

    monkeypatch.setattr(PlanService,"create_planned_session",fail)
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).status_code==409
    with Session(engine) as db:
        assert not db.scalars(select(PlannedSession)).all()
        assert db.get(WeeklyPlan,UUID(draft["id"])).state=="draft"


def test_reference_and_interval_structure():
    w=Workout.model_validate(workout(power={"min":80,"max":85},hr={"min":80,"max":90}))
    refs={"indoor":{"ftp_w":230,"hr":170,"device":"Trenażer","discipline":"road"},
          "outdoor":{"ftp_w":253,"hr":178,"device":"Korba","discipline":"road"}}
    r=session(w,refs)
    assert "184–196 W" in r["reference_text"]
    assert r["workout_structure"]["reference"]["device"]=="Trenażer"
    work=[s for s in r["workout_structure"]["steps"] if s["type"]=="work"]
    assert len(work)==3 and work[0]["targets"]["power"]["metric"]=="avg_power_pct_ftp"
    with pytest.raises(ValueError):
        session(w,{"outdoor":refs["outdoor"]})


def test_race_day_and_end_of_strategy(ready,monkeypatch):
    c,_,uid,_,endpoint,data,prefs=ready
    prefs["aims"][0]["day"]=data["days"][2]["day"]
    assert c.put(f"/v1/coaching?athlete_id={uid}",json={"revision":1,"preferences":prefs}).is_success
    assert c.get(endpoint).json()["blockers"]
    monkeypatch.setattr(ai_coach,"structured",season_fake)
    strategy_result=c.post(f"/v1/strategy?athlete_id={uid}",json={"share_context":True})
    assert strategy_result.is_success
    assert c.patch(f"/v1/strategy/{strategy_result.json()['id']}?athlete_id={uid}",
                   json={"action":"accept"}).is_success
    monkeypatch.setattr(ai_coach,"structured",week_fake)
    draft=generate(c,endpoint)
    assert all(not d["sessions"] for d in draft["proposal"]["days"][2:])
    assert "Dzień startu / celu" in c.get(endpoint).json()["days"][2]["blocked"]


def test_calendar_change_during_model_call(ready,monkeypatch):
    c,_,uid,_,endpoint,data,_=ready

    def changed(context,request,*args):
        assert calendar_row(c,uid,data["days"][0]["day"]).is_success
        return week_fake(context,request,*args)

    monkeypatch.setattr(ai_coach,"structured",changed)
    assert c.post(endpoint,json={"share_context":True}).status_code==409
    assert c.get(endpoint).json()["draft"] is None


def test_rest_only_plan(ready,monkeypatch):
    c,engine,uid,_,endpoint,data,_=ready

    def rest(context,request,*args):
        p=week_fake(context,request,*args).model_dump()
        for d in p["days"]:
            d["sessions"]=[]
            d["reason"]="Regeneracja"
        return Proposal.model_validate(p)

    monkeypatch.setattr(ai_coach,"structured",rest)
    draft=generate(c,endpoint)
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).is_success
    with Session(engine) as db:
        assert not db.scalars(select(PlannedSession)).all()
    assert c.get(endpoint).json()["accepted"]["id"]==draft["id"]


def test_heat_requires_ready_and_saves_source(ready,monkeypatch):
    c,engine,uid,_,endpoint,data,_=ready
    def with_heat(context,request,*args):
        p=week_fake(context,request,*args).model_dump()
        p["days"][0]["sessions"]=[workout(name="HEAT",minutes=45,priority="SUPPORT",
          rpe={"min":2,"max":3},intervals=None,work_rpe=None,
          heat={"minutes":25,"purpose":"Aklimatyzacja","monitoring":"RPE i samopoczucie"})]
        return Proposal.model_validate(p)
    monkeypatch.setattr(ai_coach,"structured",with_heat)
    assert c.post(endpoint,json={"share_context":True}).status_code==502
    response=c.post(endpoint,json={"share_context":True,"heat_ready":True})
    assert response.is_success,response.text
    draft=response.json()
    assert [s["id"] for s in draft["proposal"]["sources"]]==["heat-ioc"]
    assert c.patch(review_url(draft,uid),json={"action":"accept"}).is_success
    with Session(engine) as db:
        row=db.scalar(select(PlannedSession).where(PlannedSession.name=="HEAT"))
        assert row.workout_structure["heat"]["minutes"]==25
        assert "HEAT · 25 min" in row.notes
