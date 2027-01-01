from datetime import datetime,timedelta,timezone
from uuid import UUID
from zoneinfo import ZoneInfo
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine,select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import adjustment,calendar,coaching,dev,chat,strategy
from app.core.config import settings
from app.db.base import Base
from app.db.session import get_db
from app.models.entities import CanonicalSession,PlannedSession,PlanAdjustment,SessionFeedback,SessionMatch
from app.services import ai_coach
from app.services.adjustment import Decision
from test_weekly_plan import workout
from test_strategy import fake as season_fake


@pytest.fixture
def local(monkeypatch):
    eng=create_engine("sqlite://",poolclass=StaticPool,connect_args={"check_same_thread":False})
    Base.metadata.create_all(eng)
    app=FastAPI()
    for r in (adjustment,calendar,coaching,dev,chat,strategy):
        app.include_router(r.router)
    def database():
        with Session(eng) as db:
            yield db
    app.dependency_overrides[get_db]=database
    monkeypatch.setattr(settings,"openai_api_key","test-only")
    with TestClient(app) as c:
        ids=[c.post("/v1/dev/athletes",json={"display_name":n,"timezone":"Europe/Warsaw"}).json()["athlete_id"] for n in ("A","B")]
        uid=ids[0]
        today=datetime.now(ZoneInfo("Europe/Warsaw")).date()
        assert c.put("/v1/coaching?athlete_id="+uid,json={"revision":0,"preferences":{
            "minutes":[90]*7,"aims":[{"name":"Ultra","priority":"A","target":"Finisz","day":str(today+timedelta(days=60))}]}}).is_success
        monkeypatch.setattr(ai_coach,"structured",season_fake)
        strat=c.post("/v1/strategy?athlete_id="+uid,json={"share_context":True}).json()
        assert c.patch(f"/v1/strategy/{strat['id']}?athlete_id={uid}",json={"action":"accept"}).is_success
        monkeypatch.setattr(ai_coach,"structured",fake)
        yield c,eng,ids,today
    eng.dispose()


def fake(data,req,*args):
    return Decision.model_validate(dict(verdict="reduce",rationale="Wyższy koszt wysiłku",
        follow_up="Sprawdź odczucia",questions=[],evidence_ids=["load-ioc"],
        changes=[dict(index=x["index"],day=x["day"],action="replace" if x["index"]==0 else "cancel",
                      reason="Zmniejszenie obciążenia",replacement=workout(name="Spokojna jazda",minutes=20,
                      intervals=None,work_rpe=None,priority="SUPPORT",rpe={"min":2,"max":3}) if x["index"]==0 else None)
                 for x in req["candidates"]]))


def add(c,uid,today,name="Tempo",seconds=1800):
    r=c.post("/v1/calendar?athlete_id="+uid,json={"name":name,"sport":"cycling",
        "planned_start_at":today.isoformat()+"T13:00:00+01:00","planned_duration_s":seconds,
        "targets":{"rpe":{"min":2,"max":3}}})
    assert r.is_success,r.text
    return r.json()


def generate(c,uid,**payload):
    r=c.post("/v1/adjustment?athlete_id="+uid,json={"share_context":True,**payload})
    assert r.is_success,r.text
    return r.json()


def review(c,uid,draft,action):
    return c.patch(f"/v1/adjustment/{draft['id']}?athlete_id={uid}",json={"action":action})


def test_replacement_cancel_and_audit(local):
    c,eng,(uid,other),today=local
    a=add(c,uid,today,"Tempo A")
    b=add(c,uid,today,"Tempo B")
    with Session(eng) as db:
        db.get(PlannedSession,UUID(b["id"])).intervals_event_id="external"
        db.commit()
    add(c,uid,today,"Tempo C")
    data=c.get("/v1/adjustment?athlete_id="+uid).json()
    assert [x["name"] for x in data["candidates"]]==["Tempo A","Tempo C"] or set(x["name"] for x in data["candidates"])=={"Tempo A","Tempo C"}
    draft=generate(c,uid)
    with Session(eng) as db:
        assert len(db.scalars(select(PlannedSession)).all())==3
    assert review(c,other,draft,"accept").status_code==404
    assert review(c,uid,draft,"accept").is_success
    assert review(c,uid,draft,"accept").status_code==409
    with Session(eng) as db:
        entries=db.scalars(select(PlannedSession)).all()
        assert {p.name for p in entries}=={"Spokojna jazda","Tempo B"}
        assert next(p for p in entries if p.name=="Spokojna jazda").planned_duration_s==1200
        row=db.get(PlanAdjustment,UUID(draft["id"]))
        assert row.state=="accepted" and any(x["action"]=="cancel" for x in row.proposal["changes"])
    assert c.get("/v1/chat?athlete_id="+uid).json()["context"]["approved_adjustments"]


def test_stale_and_reject(local):
    c,eng,(uid,_),today=local
    add(c,uid,today)
    draft=generate(c,uid)
    add(c,uid,today,"Nowa jednostka")
    assert c.get("/v1/adjustment?athlete_id="+uid).json()["draft"]["needs_review"]
    assert review(c,uid,draft,"accept").status_code==409
    assert review(c,uid,draft,"reject").is_success


def test_signal_and_completed_protection(local):
    c,eng,(uid,_),today=local
    planned=add(c,uid,today)
    with Session(eng) as db:
        ride=CanonicalSession(athlete_id=UUID(uid),fingerprint="ride-1",sport="Ride",
             start_at=datetime.now(timezone.utc)-timedelta(minutes=30),duration_s=900)
        db.add(ride);db.flush()
        db.add(SessionFeedback(athlete_id=UUID(uid),canonical_session_id=ride.id,rpe=6,leg_fatigue=4))
        db.add(SessionMatch(athlete_id=UUID(uid),planned_session_id=UUID(planned["id"]),canonical_session_id=ride.id,
                           match_method="auto",manual_override=False))
        db.commit()
    ans=c.get("/v1/adjustment?athlete_id="+uid).json()
    assert not ans["candidates"]
    sig=c.get("/v1/adjustment/signals?athlete_id="+uid).json()["signals"]
    assert {s["kind"] for s in sig}=={"legs","rpe","duration"}


@pytest.mark.parametrize("error",["missing","day","oversize","bad_source","hold"])
def test_invalid_adjustment(local,monkeypatch,error):
    c,eng,(uid,_),today=local
    add(c,uid,today)
    def invalid(data,req,*args):
        d=fake(data,req).model_dump()
        if error=="missing":d["changes"]=[]
        elif error=="day":d["changes"][0]["day"]=str(today-timedelta(days=8))
        elif error=="oversize":d["changes"][0]["replacement"]["minutes"]=150
        elif error=="bad_source":d["evidence_ids"]=["fake"]
        else:d["verdict"]="hold"
        return Decision.model_validate(d)
    monkeypatch.setattr(ai_coach,"structured",invalid)
    assert c.post("/v1/adjustment?athlete_id="+uid,json={"share_context":True}).status_code==502
    with Session(eng) as db:
        assert not db.scalars(select(PlanAdjustment)).all()
        assert len(db.scalars(select(PlannedSession)).all())==1


def test_atomic_rollback(local,monkeypatch):
    c,eng,(uid,_),today=local
    add(c,uid,today,"Tempo A")
    add(c,uid,today,"Tempo B")
    draft=generate(c,uid)
    original=adjustment.editable
    called=0
    def conflict(*args):
        nonlocal called
        called+=1
        if called==2:
            raise ValueError("Simulated conflict")
        return original(*args)
    monkeypatch.setattr(adjustment,"editable",conflict)
    assert review(c,uid,draft,"accept").status_code==409
    with Session(eng) as db:
        assert {p.name for p in db.scalars(select(PlannedSession)).all()}=={"Tempo A","Tempo B"}
        assert db.get(PlanAdjustment,UUID(draft["id"])).state=="draft"
