from datetime import datetime, timezone

import httpx
import pytest
from sqlalchemy import select

from app.domain import session_quality as q
from app.models.entities import SourceActivity, SessionMetricSource, SessionQuality
from app.services import session_quality as service
from app.services.session_query_service import SessionQueryService
from test_session_query_service import make_db, make_fixture


def payload(n, watts=200, hr=140):
    return [{"type": "time", "data": list(range(n))},
            {"type": "watts", "data": [watts] * n},
            {"type": "heartrate", "data": [hr] * n}]


def test_normalization_preserves_gaps_zeros_and_invalid_samples():
    streams, length = q.normalize([
        {"type": "time", "data": [0, 1, 4, 5]},
        {"type": "watts", "data": [0, -1, 200, float("nan")]},
        {"type": "heartrate", "data": [0, 120, 130, 999]},
        {"type": "cadence", "data": [100]},
    ], elapsed=6)
    assert length == 6
    assert streams["watts"] == [0, None, None, None, 200, None]
    assert streams["heartrate"] == [None, 120, None, None, 130, None]
    assert "cadence" not in streams


@pytest.mark.parametrize("data,reason", [
    ([{"type":"watts","data":[1]}], "missing_time"),
    ([{"type":"time","data":[0,0]}], "invalid_time"),
    ([{"type":"time","data":[0,1.5]}], "invalid_time"),
    ([{"type":"time","data":[0,604800]}], "invalid_time"),
    ([{"type":"time","data":[0]},{"type":"time","data":[0]}], "duplicate_channel"),
    ([{"type":"time","data":[0]}], "missing_channels"),
])
def test_bad_streams(data, reason):
    with pytest.raises(ValueError, match=reason):
        q.normalize(data)


def test_timeline_does_not_treat_truncated_record_as_full_activity():
    with pytest.raises(ValueError, match="incomplete_timeline"):
        q.normalize(payload(60), elapsed=3600)


def test_steady_decoupling_sign_and_windows():
    n=3600
    streams={"watts":[200]*n,"heartrate":[140]*1800+[154]*1800}
    result=q.decoupling(streams,n,{"type":"steady"})
    assert result["status"] == "steady_estimate"
    assert result["drift_pct"] == pytest.approx((1-140/154)*100,abs=.01)
    assert result["halves"][0]["start_s"] == 600
    assert result["halves"][1]["end_s"] == 3000


@pytest.mark.parametrize("kind", ["heat","interval","variable","missing","short","gap"])
def test_decoupling_rejects_unsuitable_comparison(kind):
    n=3600
    streams={"watts":[200]*n,"heartrate":[140]*n}
    structure={}
    if kind == "heat":
        structure={"heat":{"minutes":20}}
    elif kind == "interval":
        structure={"type":"intervals"}
    elif kind == "variable":
        streams["watts"][1800:]=[300]*1800
    elif kind == "missing":
        del streams["heartrate"]
    elif kind == "short":
        n=2000
    else:
        streams["heartrate"][600:1000]=[None]*400
    assert q.decoupling(streams,n,structure)["status"] != "steady_estimate"


def test_repetitions_alignment_and_reference():
    n=1000
    streams={"watts":[200]*n,"heartrate":[140]*n,"cadence":[85]*n}
    structure={"environment":"indoor","steps":[{"type":"warmup","duration_s":100},
        {"type":"work","duration_s":200,"targets":{
            "power":{"metric":"avg_power_pct_ftp","min":75,"max":85},
            "hr":{"metric":"avg_hr_pct_threshold","min":75,"max":85},
            "cadence":{"mode":"range","min_rpm":80,"max_rpm":90}}},
        {"type":"recovery","duration_s":50},
        {"type":"work","duration_s":200,"targets":{"power":{"metric":"avg_power_pct_ftp","min":75,"max":85}}}]}
    perf={"environment":"indoor","ftp_w":250,"threshold_hr_bpm":170}
    selected={k:True for k in streams}
    provisional=q.interval_report(streams,n,structure,perf,selected,None)
    assert provisional["status"] == "provisional_schedule"
    result=q.interval_report(streams,n,structure,perf,selected,30)
    first, second=result["repetitions"]
    assert result["status"] == "confirmed_schedule"
    assert first["start_s"] == 130 and second["start_s"] == 380
    assert first["metrics"]["watts"]["within_range"] == 1
    assert first["metrics"]["cadence"]["within_range"] == 1
    assert "target" not in first["metrics"]["heartrate"]  # short HR lag
    structure["reference"]={"ftp_w":260}
    assert "target" not in q.interval_report(streams,n,structure,perf,selected,0)["repetitions"][0]["metrics"]["watts"]
    structure.pop("reference")
    selected["watts"]=False
    assert "target" not in q.interval_report(streams,n,structure,perf,selected,0)["repetitions"][0]["metrics"]["watts"]


def test_incomplete_rep_has_no_average_or_target_compliance():
    data=q.stats([200.0]*50+[None]*20,0,100,(190,210))
    assert data["coverage"] == .5 and data["average"] is None
    assert "within_range" not in data


def test_durability_work_and_actual_peaks():
    n=7200
    watts=[250]*2400+[150]*2400+[200]*2400
    result=q.durability({"watts":watts},n)
    assert result["status"] == "observed_peaks"
    assert result["measured_work_kj"] == 1440
    for w in result["windows"]:
        assert (w["early_w"],w["late_w"],w["late_early_pct"]) == (250,200,80)
        assert w["measured_work_before_late_kj"] == 960
        assert w["work_coverage"] == 1
    watts[4800:7200]=[None]*2400
    assert q.durability({"watts":watts},n)["status"] == "insufficient_coverage"


class Fake:
    def __init__(self, data=None):
        self.calls=[]
        self.data=data if data is not None else payload(3600)

    def activity_streams(self, activity):
        self.calls.append(activity)
        return self.data


def test_single_recording_provenance_cache_and_invalidation():
    with make_db() as db:
        athlete,s=make_fixture(db)
        sources=list(db.scalars(select(SourceActivity).where(SourceActivity.athlete_id==athlete.id)))
        garmin=next(x for x in sources if x.provider_activity_id=="garmin-001")
        mywhoosh=next(x for x in sources if x.provider_activity_id=="mywhoosh-001")
        db.add(SessionMetricSource(canonical_session_id=s.id,metric_name="avg_power_w",
                                  source_activity_id=mywhoosh.id,quality_score=.99,selection_reason="power"))
        db.commit()
        fake=Fake()
        r=service.refresh(db,s,client=fake)
        assert fake.calls==["mywhoosh-001"]  # no second fetch, no mixing HR
        assert r["source"]["selected"]["heartrate"] is False
        assert r["status"]=="available"
        assert db.get(SessionQuality,s.id)
        assert service.refresh(db,s,client=fake)==r
        assert len(fake.calls)==1
        detail=SessionQueryService(db).get_session(athlete.id,s.id)
        assert detail["quality"]["method"]==q.VERSION
        assert service.coach_evidence(db,s)["selected_channels"]["heartrate"] is False
        assert "source" not in service.coach_evidence(db,s)
        garmin.payload_hash="changed"
        db.commit()
        assert service.current(db,s)=={"status":"stale"}
        assert service.coach_evidence(db,s)=={"status":"stale"}
        service.refresh(db,s,client=fake)
        assert len(fake.calls)==2


def test_missing_provider_or_invalid_streams_do_not_create_false_result():
    with make_db() as db:
        _,s=make_fixture(db)
        assert service.refresh(db,s,client=Fake([]))["status"]=="missing_time"
        assert service.current(db,s)=={"status":"not_imported"}
        class Failing:
            def activity_streams(self, _):
                raise httpx.ReadTimeout("timeout")
        assert service.refresh(db,s,client=Failing())["status"]=="provider_unavailable"
        service.refresh(db,s,client=Fake())
        assert service.refresh(db,s,client=Failing(),force=True)["refresh_error"] is True
        assert service.current(db,s)["status"]=="available"


def test_client_endpoint_and_channels(monkeypatch):
    from app.clients.intervals import IntervalsClient
    def get(url, **kwargs):
        assert url=="https://example.test/api/v1/activity/i123/streams.json"
        assert kwargs["params"]=={"types":"time,watts,heartrate,cadence"}
        return httpx.Response(200,json=payload(10),request=httpx.Request("GET",url))
    monkeypatch.setattr(httpx,"get",get)
    assert IntervalsClient("https://example.test/api/v1","test").activity_streams("i123")==payload(10)


def test_unknown_sport_does_not_request_streams():
    with make_db() as db:
        _,s=make_fixture(db)
        s.sport="Run"
        fake=Fake()
        assert service.refresh(db,s,client=fake)=={"status":"unsupported_sport"}
        assert fake.calls==[]


def test_real_route_persists_alignment_detects_plan_change_and_gives_signal(monkeypatch):
    from app.api.routes.sessions import analyze_quality
    from app.models.entities import SessionMatch, SessionAnalysis
    from app.core.config import settings
    from app.services.adjustment import signals
    from test_session_analyzer import make_plan
    from zoneinfo import ZoneInfo
    from uuid import uuid4
    from fastapi import HTTPException

    with make_db() as db:
        athlete,s=make_fixture(db)
        s.start_at=datetime.now(timezone.utc)
        plan=make_plan(db,athlete,duration_s=3600)
        plan.workout_structure={"type":"intervals","environment":"indoor","steps":[
            {"type":"warmup","duration_s":600},
            {"type":"work","duration_s":600,"targets":{"power":{"metric":"avg_power_pct_ftp","min":80,"max":85}}},
            {"type":"cooldown","duration_s":2400},
        ]}
        garmin=db.scalar(select(SourceActivity).where(SourceActivity.provider_activity_id=="garmin-001"))
        db.add(SessionMetricSource(canonical_session_id=s.id,metric_name="avg_power_w",
                                  source_activity_id=garmin.id,quality_score=.99,selection_reason="power"))
        db.add(SessionMatch(athlete_id=athlete.id,canonical_session_id=s.id,planned_session_id=plan.id))
        db.add(SessionAnalysis(athlete_id=athlete.id,canonical_session_id=s.id,planned_session_id=plan.id,
                               classification="on_plan",evidence={"performance":{"environment":"indoor","ftp_w":300}}))
        db.commit()
        fake=Fake()
        monkeypatch.setattr(settings,"intervals_api_key","test-only")
        monkeypatch.setattr(service,"IntervalsClient",lambda *a,**kw:fake)
        with pytest.raises(HTTPException) as exc:
            analyze_quality(s.id,uuid4(),None,False,db)
        assert exc.value.status_code == 404
        result=analyze_quality(s.id,athlete.id,None,False,db)
        assert result["interval"]["status"]=="provisional_schedule"
        zone=ZoneInfo("Europe/Warsaw")
        today=datetime.now(zone).date()
        assert not any(x["kind"]=="interval_quality" for x in signals(db,athlete.id,today,zone))
        result=analyze_quality(s.id,athlete.id,0,False,db)
        assert result["interval"]["status"]=="confirmed_schedule"
        assert result["interval"]["repetitions"][0]["metrics"]["watts"]["average_in_range"] is False
        assert any(x["kind"]=="interval_quality" for x in signals(db,athlete.id,today,zone))
        assert analyze_quality(s.id,athlete.id,None,True,db)["interval"]["status"]=="provisional_schedule"
        analyze_quality(s.id,athlete.id,0,False,db)
        # Re-recorded timeline requires new confirmation even when scalar metadata didn't change.
        fake.data=payload(3600)
        for channel in fake.data:
            del channel["data"][30]
        assert analyze_quality(s.id,athlete.id,None,False,db)["interval"]["status"]=="provisional_schedule"
        plan.workout_structure={**plan.workout_structure,"changed":True}
        db.commit()
        assert service.current(db,s)["status"]=="stale"
