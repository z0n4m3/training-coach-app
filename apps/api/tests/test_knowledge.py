from datetime import datetime,date,timedelta,timezone
import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.config import settings
from app.db.base import Base
from app.models.entities import ResearchCache
from app.services import knowledge,weekly_plan
from test_weekly_plan import workout


def test_filter_and_public_query(monkeypatch):
    def item(pmid,types,**kw):
        return dict(pmid=pmid,source="MED",pubTypeList={"pubType":types},title="Review",
                    abstractText="<p>Abstract</p>",pubYear="2026",**kw)
    entries=[item("12345",["Systematic Review"]),item("12346",["Journal Article"]),
             item("12347",["Meta-Analysis","Retracted Publication"]),item("12348",["Meta-Analysis"],commentCorrectionList={"commentCorrection":[{"type":"RetractionIn"}]}),
             item("36150754",["Guideline"])]
    def mock(url,params,**kwargs):
        assert url.startswith("https://www.ebi.ac.uk/europepmc/")
        assert "SRC:MED" in params["query"] and "sort_date:y" in params["query"]
        return httpx.Response(200,json={"resultList":{"result":entries}},request=httpx.Request("GET",url))
    monkeypatch.setattr(httpx,"get",mock)
    result=knowledge.fetch("heat",date(2026,12,29))
    assert [r["id"] for r in result]==["pmid-12345"]
    assert result[0]["abstract"]=="Abstract" and result[0]["tier"]=="screened"


def test_cache_refresh_and_failure(monkeypatch):
    engine=create_engine("sqlite://")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(settings,"research_enabled",True)
    calls=[]
    def fetch(topic,today):
        calls.append(topic)
        return [{"id":topic,"tier":"screened","title":"Review","year":"2026","url":"https://pubmed.ncbi.nlm.nih.gov/1/","topic":topic}]
    monkeypatch.setattr(knowledge,"fetch",fetch)
    with Session(engine) as db:
        first=knowledge.refresh(db)
        assert len(first["recent"])==4
        knowledge.refresh(db)
        assert len(calls)==4
        row=db.get(ResearchCache,"public")
        row.attempted_at=datetime.now(timezone.utc)-timedelta(days=8)
        db.commit()
        def fail(*args):
            raise httpx.ConnectError("offline")
        monkeypatch.setattr(knowledge,"fetch",fail)
        second=knowledge.refresh(db)
        assert second["recent"]==first["recent"]
        assert all(t["status"]=="unavailable" for t in second["topics"].values())
    engine.dispose()


def test_heat_guardrails_and_source():
    w=weekly_plan.Workout.model_validate(workout(name="HEAT",minutes=45,priority="SUPPORT",intervals=None,
       work_rpe=None,rpe={"min":2,"max":3},heat={"minutes":25,"purpose":"Aklimatyzacja","monitoring":"RPE"}))
    with pytest.raises(ValueError):
        weekly_plan.session(w,{},False)
    result=weekly_plan.session(w,{},True)
    assert result["workout_structure"]["heat"]["source_id"]=="heat-ioc"
    assert result["planned_duration_s"]==2700
    w.rpe.max=6
    with pytest.raises(ValueError):
        weekly_plan.session(w,{},True)
    with pytest.raises(ValueError):
        knowledge.cite(["fabricated"],{"foundation":knowledge.FOUNDATION,"recent":[]})
