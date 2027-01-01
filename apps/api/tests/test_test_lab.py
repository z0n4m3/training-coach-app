from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import dev, coaching, cycling_equipment, test_lab as route
from app.db.base import Base
from app.db.session import get_db
from app.domain import test_lab as domain
from app.models.entities import (
    Athlete, CanonicalSession, CanonicalSessionSource, PerformanceTest,
    PerformanceTestResult, PerformanceChangeProposal, SourceActivity, ZoneSet,
)
from app.schemas.performance import ZoneSetCreate
from app.schemas.test_lab import Capture, Observation
from app.services import ai_coach, test_lab, weekly_plan
from app.services.performance_profile_service import PerformanceProfileService

NOW = datetime.now(timezone.utc)


@pytest.fixture
def local():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    app = FastAPI()
    for r in (dev.router, coaching.router, cycling_equipment.router, route.router):
        app.include_router(r)
    def database():
        with Session(engine) as db:
            yield db
    app.dependency_overrides[get_db] = database
    with TestClient(app) as c:
        a, b = [c.post("/v1/dev/athletes", json={"display_name": n, "timezone": "Europe/Warsaw"}).json()["athlete_id"] for n in ("A","B")]
        def device(uid, name, category):
            result = c.post("/v1/cycling/equipment/devices", json={"athlete_id":uid,"name":name,
                "category":category,"mobility":"movable","capabilities":{"power_measurement":True}})
            assert result.status_code == 201
            return result.json()["id"]
        trainer = device(a, "Trainer", "trainer")
        meter = device(a, "Meter", "power_meter")
        foreign = device(b, "Other", "power_meter")
        yield c, engine, a, b, trainer, meter, foreign
    engine.dispose()


def ftp(uid, device, watts=260, days=1, **overrides):
    data = {"athlete_id":uid, "protocol":domain.FTP, "environment":"indoor","discipline":"road",
            "tested_at":(NOW-timedelta(days=days)).isoformat(), "body_mass_kg":75,
            "source_confirmed":True,"protocol_completed":True,"comparable_conditions":True,
            "observations":[{"power_source_id":device,"power20_w":watts}]}
    data.update(overrides)
    return data


def udt(uid, device, days=1, **overrides):
    data = ftp(uid,device,days=days,protocol=domain.UDT,environment="outdoor")
    data["observations"] = [{"power_source_id":device,"power20_w":225,"power5_w":300,
                             "preload_kj":1950,"preload_s":10800,"recovery_s":600}]
    data.update(overrides)
    return data


def record(c, data, status=201):
    r = c.post("/v1/test-lab/results", json=data)
    assert r.status_code == status, r.text
    return r.json()


def view(c, uid):
    r=c.get("/v1/test-lab?athlete_id="+uid)
    assert r.is_success, r.text
    return r.json()


def make_baseline(engine, uid, device, ftp_w=230, env="indoor", disc="road"):
    with Session(engine) as db:
        return PerformanceProfileService(db).create_zone_set(ZoneSetCreate(
            athlete_id=UUID(uid), power_source_id=UUID(device), sport="cycling",
            discipline=disc, environment=env, ftp_w=ftp_w, effective_from=NOW-timedelta(days=90)))


def test_pure_ftp_estimate_only_confirmed_fresh_test():
    r=domain.evaluate(domain.FTP,{"power20_w":260},75,True,True,False,"manual")
    assert r["estimated_ftp_w"]==247 and r["power20_wkg"]==pytest.approx(3.467)
    for completed,conditions,heat in [(False,True,False),(True,False,False),(True,True,True)]:
        r=domain.evaluate(domain.FTP,{"power20_w":260},75,completed,conditions,heat,"manual")
        assert r["estimated_ftp_w"] is None and not r["eligible"]


def test_udt_work_reference_no_ftp_and_inconsistent_work():
    values={"power20_w":225,"power5_w":300,"preload_kj":1950,"preload_s":10800,"recovery_s":600}
    r=domain.evaluate(domain.UDT,values,75,True,True,False,"manual")
    assert r["preload_kj_kg"]==26 and r["target_preload_kj"]==1950
    assert r["power5_wkg"]==4 and r["estimated_ftp_w"] is None
    assert r["eligible"]
    r=domain.evaluate(domain.UDT,{**values,"preload_kj":1700},75,True,True,False,"manual")
    assert r["reasons"]==["preload_outside_tolerance"]
    with pytest.raises(ValueError,match="Work before"):
        domain.evaluate(domain.UDT,{**values,"work_before20_kj":2000},75,True,True,False,"manual")


def test_exact_stream_windows_and_work():
    o=Observation(power_source_id=uuid4(), mode="streams", source_activity_id=uuid4(),
                  preload_start_s=0, five_start_s=10000, twenty_start_s=10900)
    p=[195.0]*10000+[300.0]*300+[100.0]*600+[225.0]*1200
    values=domain.from_stream(p,domain.UDT,o)
    assert values["preload_kj"]==1950
    assert values["power5_w"]==300 and values["power20_w"]==225
    assert values["work_before20_kj"]==2100 and values["recovery_s"]==600
    p[23]=None
    with pytest.raises(ValueError,match="Missing power"):
        domain.from_stream(p,domain.UDT,o)


@pytest.mark.parametrize("changes",[
 {"body_mass_kg":None}, {"observations":[{"power_source_id":str(uuid4()),"power20_w":220,"power5_w":300,"preload_kj":1950,"preload_s":10000}]},
 {"observations":[{"power_source_id":str(uuid4()),"power20_w":220,"power5_w":300,"preload_kj":1950,"preload_s":10000,"recovery_s":0}]},
 {"tested_at":"2026-01-01T12:00:00"}, {"source_confirmed":False},
])
def test_bad_udt_capture(changes):
    with pytest.raises(ValidationError):
        Capture.model_validate(udt(str(uuid4()),str(uuid4()),**changes))


def test_two_sources_one_physical_test_and_idempotent(local):
    c,engine,a,b,trainer,meter,foreign=local
    body=ftp(a,trainer,observations=[{"power_source_id":trainer,"power20_w":260},
                                    {"power_source_id":meter,"power20_w":275}])
    first=record(c,body)
    repeated=record(c,body)
    assert first["id"]==repeated["id"]
    assert sorted(x["estimated_ftp_w"] for x in first["results"])==[247,261.2] or sorted(x["estimated_ftp_w"] for x in first["results"])==[247,261.3]
    assert len(view(c,a)["history"])==2 and view(c,b)["history"]==[]
    assert all(r["comparison"] is None for r in view(c,a)["history"])
    record(c,{**body,"notes":"changed"},409)
    record(c,ftp(a,foreign,days=2),404)
    record(c,ftp(a,trainer,days=2,environment="outdoor"),400)
    with Session(engine) as db:
        assert len(db.scalars(select(PerformanceTest)).all())==1
        assert len(db.scalars(select(PerformanceTestResult)).all())==2
        assert not db.scalars(select(ZoneSet)).all()


def test_indoor_outdoor_and_protocol_not_compared(local):
    c,_,a,_,trainer,meter,_=local
    record(c,ftp(a,meter,250,days=25))
    record(c,ftp(a,meter,275,days=5,environment="outdoor"))
    record(c,ftp(a,trainer,260,days=10))
    record(c,ftp(a,meter,264,days=1))
    rows=view(c,a)["history"]
    latest=rows[0]
    assert latest["comparison"]["power20_delta_w"]==14
    assert rows[1]["comparison"] is None and rows[2]["comparison"] is None


def test_udt_comparable_work_duration_and_recovery(local):
    c,_,a,_,_,meter,_=local
    record(c,udt(a,meter,60))
    body=udt(a,meter,10)
    body["observations"][0].update(power20_w=240,power5_w=310,preload_kj=1970,recovery_s=610)
    record(c,body)
    latest=view(c,a)["history"][0]
    assert latest["comparison"]["power20_delta_w"]==15
    assert latest["comparison"]["power5_delta_w"]==10
    body=udt(a,meter,1)
    body["observations"][0]["recovery_s"]=900
    record(c,body)
    assert view(c,a)["history"][0]["comparison"] is None
    assert view(c,a)["candidates"]==[]


def test_ftp_proposal_requires_approval_and_never_rewrites_history(local):
    c,engine,a,b,trainer,_,_=local
    baseline=make_baseline(engine,a,trainer)
    r=record(c,ftp(a,trainer))
    data=view(c,a)
    assert data["candidates"][0]["current_ftp_w"]==230
    result=c.post("/v1/test-lab/proposals",json={"athlete_id":a,"test_id":r["id"],"power_source_id":trainer})
    assert result.status_code==201,result.text
    proposal=result.json()
    with Session(engine) as db:
        assert len(db.scalars(select(ZoneSet)).all())==1
    endpoint="/v1/test-lab/proposals/"+proposal["id"]
    assert c.post(endpoint,json={"athlete_id":b,"action":"approve","confirmed":True}).status_code==404
    assert c.post(endpoint,json={"athlete_id":a,"action":"approve","confirmed":False}).status_code==422
    result=c.post(endpoint,json={"athlete_id":a,"action":"approve","confirmed":True})
    assert result.status_code==200,result.text
    assert result.json()["status"]=="approved"
    assert c.post(endpoint,json={"athlete_id":a,"action":"approve","confirmed":True}).json()["status"]=="approved"
    with Session(engine) as db:
        zones=list(db.scalars(select(ZoneSet)))
        assert len(zones)==2
        assert db.get(ZoneSet,baseline["id"]).ftp_w==230
        new=db.get(ZoneSet,UUID(result.json()["applied_zone_set_id"]))
        assert new.ftp_w==247
        assert new.effective_from.replace(tzinfo=timezone.utc)>=NOW-timedelta(minutes=1)
    assert view(c,a)["candidates"][0]["status"]=="no_change"


def test_reject_and_stale_after_new_incomplete_result(local):
    c,engine,a,_,trainer,_,_=local
    make_baseline(engine,a,trainer)
    result=record(c,ftp(a,trainer,days=10))
    create={"athlete_id":a,"test_id":result["id"],"power_source_id":trainer}
    p=c.post("/v1/test-lab/proposals",json=create).json()
    record(c,ftp(a,trainer,days=1,protocol_completed=False))
    assert view(c,a)["candidates"]==[]
    endpoint="/v1/test-lab/proposals/"+p["id"]
    assert c.post(endpoint,json={"athlete_id":a,"action":"approve","confirmed":True}).status_code==409
    assert c.post(endpoint,json={"athlete_id":a,"action":"reject","confirmed":True}).json()["status"]=="rejected"
    with Session(engine) as db:
        assert len(db.scalars(select(ZoneSet)).all())==1


def test_old_test_review_signal_only(local):
    c,_,a,_,trainer,_,_=local
    record(c,ftp(a,trainer,days=50))
    d=view(c,a)
    assert not d["candidates"]
    signal=next(r for r in d["recommendations"] if r["protocol"]==domain.FTP)
    assert signal["status"]=="review_due" and not signal["automatic_test"]
    assert "readiness_unknown" in signal["cautions"]


def make_linked(db, uid, sessions_count=1):
    sess=CanonicalSession(athlete_id=UUID(uid), sport="Ride",indoor=False,
                          start_at=NOW-timedelta(days=1),duration_s=12100,fingerprint=uuid4().hex)
    db.add(sess);db.flush()
    src=SourceActivity(athlete_id=UUID(uid),provider="intervals",provider_activity_id="test-record",
                       recording_source="Garmin",sport="Ride",indoor=False,start_at=sess.start_at,
                       raw_payload={"elapsed_time":12100}, payload_hash="hash")
    db.add(src);db.flush()
    db.add(CanonicalSessionSource(canonical_session_id=sess.id,source_activity_id=src.id,role="PRIMARY"))
    db.commit()
    return sess.id,src.id


class FakeStreams:
    def __init__(self, missing=False):
        self.calls=[]
        self.missing=missing
    def activity_streams(self, id):
        self.calls.append(id)
        watts=[195]*10000+[300]*300+[100]*600+[225]*1200
        if self.missing: watts[5]=None
        return [{"type":"time","data":list(range(len(watts)))},{"type":"watts","data":watts}]


def test_stream_capture_and_model_evidence_no_internal_ids(local):
    _,engine,a,_,_,meter,_=local
    with Session(engine) as db:
        s,source=make_linked(db,a)
        body=udt(a,meter,canonical_session_id=str(s),tested_at=None,observations=[
            {"power_source_id":meter,"mode":"streams","source_activity_id":str(source),
             "preload_start_s":0,"five_start_s":10000,"twenty_start_s":10900}])
        fake=FakeStreams()
        captured=test_lab.capture(db,Capture.model_validate(body),client=fake)
        assert captured["results"][0]["metrics"]["test_lab"]["preload_kj_kg"]==26
        assert captured["results"][0]["derivation"]["source_activity_id"]==str(source)
        assert fake.calls==["test-record"]
        test_lab.capture(db,Capture.model_validate(body),client=fake)
        assert fake.calls==["test-record"]
        evidence=ai_coach.evidence(db,db.get(Athlete,UUID(a)),[])["performance_tests"]
        assert evidence["results"][0]["power5_w"]==300
        assert "test_id" not in evidence["results"][0] and "device_id" not in evidence["results"][0]
        assert "test-record" not in str(evidence) and str(source) not in str(evidence)


def test_stream_missing_or_wrong_record_rejected(local):
    _,engine,a,b,_,meter,_=local
    with Session(engine) as db:
        s,source=make_linked(db,a)
        _,other=make_linked(db,b)
        body=udt(a,meter,canonical_session_id=str(s),tested_at=None,observations=[
            {"power_source_id":meter,"mode":"streams","source_activity_id":str(other),
             "preload_start_s":0,"five_start_s":10000,"twenty_start_s":10900}])
        fake=FakeStreams(True)
        with pytest.raises(LookupError):
            test_lab.capture(db,Capture.model_validate(body),client=fake)
        assert not fake.calls
        body["observations"][0]["source_activity_id"]=str(source)
        with pytest.raises(ValueError,match="Missing power"):
            test_lab.capture(db,Capture.model_validate(body),client=fake)
        assert not db.scalars(select(PerformanceTest)).all()


def test_preferences_resolve_independent_hr_and_do_not_mix_power():
    zones=[
        dict(sport="cycling",environment="indoor",discipline="road",device="Trainer",ftp_w=245,hr=None),
        dict(sport="cycling",environment="indoor",discipline="road",device="Meter",ftp_w=260,hr=None),
        dict(sport="cycling",environment="indoor",discipline=None,device=None,ftp_w=None,hr=176),
    ]
    assert weekly_plan.references({"zones":zones})["indoor"] is None
    data={"zones":zones,"preferences":{"power_references":{"indoor":{"device":"Trainer","discipline":"road"}}}}
    r=weekly_plan.references(data)["indoor"]
    assert r["ftp_w"]==245 and r["hr"]==176 and r["device"]=="Trainer"
    data["preferences"]["power_references"]["indoor"]["device"]="Missing"
    assert weekly_plan.references(data)["indoor"] is None


def test_withdraw_has_audit_and_can_capture_correction(local):
    c, engine, a, b, trainer, _, _ = local
    make_baseline(engine, a, trainer)
    data = ftp(a, trainer)
    first = record(c, data)
    proposal = c.post("/v1/test-lab/proposals", json={
        "athlete_id": a, "test_id": first["id"], "power_source_id": trainer
    }).json()
    endpoint = "/v1/test-lab/results/" + first["id"]
    payload = {"athlete_id": a, "confirmed": True, "reason": "Błędnie przypisany pomiar"}
    assert c.post(endpoint, json={**payload, "athlete_id": b}).status_code == 404
    assert c.post(endpoint, json=payload).status_code == 200
    lab = view(c, a)
    assert lab["history"][0]["voided"]
    assert lab["candidates"] == []
    assert lab["proposals"][0]["status"] == "superseded"
    assert c.post("/v1/test-lab/proposals/"+proposal["id"], json={
        "athlete_id": a, "action": "approve", "confirmed": True
    }).status_code == 409
    second = record(c, data)
    assert second["id"] != first["id"]
    assert len(view(c, a)["history"]) == 2


def test_withdraw_approved_blocked(local):
    c, engine, a, _, trainer, _, _ = local
    make_baseline(engine, a, trainer)
    first = record(c, ftp(a, trainer))
    p = c.post("/v1/test-lab/proposals", json={
        "athlete_id": a, "test_id": first["id"], "power_source_id": trainer
    }).json()
    assert c.post("/v1/test-lab/proposals/"+p["id"], json={
        "athlete_id": a, "action": "approve", "confirmed": True
    }).status_code == 200
    assert c.post("/v1/test-lab/results/"+first["id"], json={
        "athlete_id": a, "confirmed": True, "reason": "Weryfikacja"
    }).status_code == 409


def test_custom_zones_never_silently_removed(local):
    c, engine, a, _, trainer, _, _ = local
    base = make_baseline(engine, a, trainer)
    with Session(engine) as db:
        zone = db.get(ZoneSet, base["id"])
        zone.power_zones = {"custom": {"min_w": 100, "max_w": 180}}
        db.commit()
    first = record(c, ftp(a, trainer))
    assert view(c, a)["candidates"][0]["status"] == "custom_zones_review"
    assert c.post("/v1/test-lab/proposals", json={
        "athlete_id": a, "test_id": first["id"], "power_source_id": trainer
    }).status_code == 409
