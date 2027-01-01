from datetime import datetime,time,timezone
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo
import httpx
from fastapi import APIRouter,Depends,HTTPException
from pydantic import Field
from sqlalchemy import select,update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.routes.calendar import CalendarEntry,editable
from app.api.routes.coaching import athlete_or_404
from app.api.routes.strategy import lock
from app.api.routes.weekly_plan import heat_notes
from app.core.config import settings
from app.db.session import get_db
from app.models.entities import Athlete,PlanAdjustment
from app.schemas.coaching import Input
from app.services import adjustment as adapt,ai_coach,knowledge
from app.services.calendar_service import planning_week
from app.services.coaching_context import aware
from app.services.strategy import parse_day

router=APIRouter(prefix="/v1/adjustment",tags=["coaching"])

class Generate(Input):
    share_context: Literal[True]
    remarks: str=Field(default="",max_length=1500)
    heat_ready: bool=False

class Review(Input):
    action: Literal["accept","reject"]

def view(row,fingerprint):
    return dict(id=row.id,state=row.state,proposal=row.proposal,week=row.week_start,
                model=row.model,needs_review=row.state=="draft" and row.fingerprint!=fingerprint)

def rows(db,uid,week):
    return db.scalars(select(PlanAdjustment).where(PlanAdjustment.athlete_id==uid,
        PlanAdjustment.week_start==week,PlanAdjustment.state.in_(["draft","accepted"]))
        .order_by(PlanAdjustment.created_at.desc(),PlanAdjustment.id)).all()

def load(db,athlete):
    data=ai_coach.evidence(db,athlete,[])
    req,ids,fp=adapt.prepare(db,athlete.id,data)
    return data,req,ids,fp

@router.get("/signals")
def get_signals(athlete:Athlete=Depends(athlete_or_404),db:Session=Depends(get_db)):
    from app.services.coaching_context import context
    data=context(db,athlete,datetime.now(timezone.utc))
    flags=adapt.signals(db,athlete.id,data["today"],ZoneInfo(data["timezone"]))
    from app.services.weekly_plan import monday
    from app.services.workflow import latest, review_signature
    accepted=latest(db,PlanAdjustment,athlete.id,"accepted",monday(data["today"]))
    receipt=accepted.proposal.get("review_receipt") if accepted else None
    reviewed=False
    if flags and receipt:
        full,req,_,_=load(db,athlete)
        flags=req["signals"]
        reviewed=receipt.get("signature")==review_signature(full,req)
    return {"signals":flags,"reviewed":reviewed}

@router.get("")
def get_adjustment(athlete:Athlete=Depends(athlete_or_404),db:Session=Depends(get_db)):
    data,req,_,fp=load(db,athlete)
    versions=rows(db,athlete.id,parse_day(req["week"]))
    draft=next((r for r in versions if r.state=="draft"),None)
    accepted=next((r for r in versions if r.state=="accepted"),None)
    return dict(**req,context=data,enabled=bool(settings.openai_api_key.strip()),
                model=settings.openai_model,draft=view(draft,fp) if draft else None,
                accepted=view(accepted,fp) if accepted else None)

@router.post("")
def generate(payload:Generate,athlete:Athlete=Depends(athlete_or_404),db:Session=Depends(get_db)):
    if not settings.openai_api_key.strip():
        raise HTTPException(503,"Coach not configured")
    uid=athlete.id
    knowledge.refresh(db)
    data,req,ids,fp=load(db,athlete)
    week=parse_day(req["week"])
    prior=rows(db,uid,week)
    versions=[(r.id,r.state) for r in prior]
    previous=next((r.proposal for r in prior if r.state=="draft"),None)
    request={**req,"remarks":payload.remarks,"previous_draft":previous,"heat_ready":payload.heat_ready}
    db.rollback()
    try:
        decision=ai_coach.structured(data,request,adapt.INSTRUCTIONS,adapt.Decision,"plan_adjustment",6500)
        proposal=adapt.validate(decision,req,data["knowledge"],payload.heat_ready)
    except httpx.TimeoutException:
        raise HTTPException(504,"Coach timeout") from None
    except (httpx.HTTPError,ValueError,TypeError,KeyError,AttributeError,OverflowError):
        raise HTTPException(502,"Invalid adjustment") from None
    athlete=lock(db,uid)
    _,new_req,new_ids,current=load(db,athlete)
    if current!=fp or new_req["week"]!=req["week"] or new_ids!=ids or [(r.id,r.state) for r in rows(db,uid,week)]!=versions:
        raise HTTPException(409,"Inputs changed")
    db.execute(update(PlanAdjustment).where(PlanAdjustment.athlete_id==uid,
        PlanAdjustment.week_start==week,PlanAdjustment.state=="draft").values(state="archived"))
    row=PlanAdjustment(athlete_id=uid,week_start=week,state="draft",fingerprint=fp,
                       proposal=proposal,model=settings.openai_model)
    db.add(row)
    db.commit()
    return view(row,fp)

@router.patch("/{version_id}")
def review(version_id:UUID,payload:Review,athlete:Athlete=Depends(athlete_or_404),db:Session=Depends(get_db)):
    uid=athlete.id
    lock(db,uid)
    row=db.scalar(select(PlanAdjustment).where(PlanAdjustment.athlete_id==uid,PlanAdjustment.id==version_id))
    if not row:
        raise HTTPException(404,"Unknown adjustment")
    if row.state!="draft":
        raise HTTPException(409,"Already reviewed")
    if payload.action=="reject":
        row.state="rejected"
        db.commit()
        return view(row,row.fingerprint)
    data,req,ids,fp=load(db,athlete)
    if fp!=row.fingerprint or row.week_start.isoformat()!=req["week"]:
        raise HTTPException(409,"Inputs changed")
    zone=ZoneInfo(data["timezone"])
    try:
        for ch in row.proposal["changes"]:
            if ch["action"]=="keep":
                continue
            plan=editable(db,uid,ids[ch["index"]])
            if ch["action"]=="cancel":
                db.delete(plan)
                continue
            new=ch["after"]
            d=parse_day(ch["day"])
            at=(aware(plan.planned_start_at) if ch["day"]==ch["before"]["day"]
                else datetime.combine(d,time(12),zone))
            structure={**new["workout_structure"],"adjustment_id":str(row.id)}
            if ch["day"]==ch["before"]["day"] and not (plan.workout_structure or {}).get("flexible_time"):
                structure["flexible_time"]=False
            if (plan.workout_structure or {}).get("weekly_plan_id"):
                structure["weekly_plan_id"]=plan.workout_structure["weekly_plan_id"]
            notes="\n".join(filter(None,[new["objective"],new["notes"],new["reference_text"],
                            "Ocena: "+new["checkpoint"],"Korekta: "+new["adjustment"],
                            "Powód zmiany: "+ch["reason"],heat_notes(structure)]))
            entry=CalendarEntry(planned_start_at=at,name=new["name"],sport=new["sport"],
                priority=new["priority"],planned_duration_s=new["planned_duration_s"],
                targets=new["targets"],notes=notes,workout_structure=structure)
            if ch["day"]!=ch["before"]["day"]:
                plan.training_week_id=planning_week(db,uid,d).id
            plan.planned_start_at=at.astimezone(timezone.utc)
            for key in ("name","sport","priority","planned_duration_s","targets","notes","workout_structure"):
                setattr(plan,key,getattr(entry,key))
            plan.session_type=None
            plan.planned_distance_m=None
        row.state="accepted"
        db.flush()
        # A receipt is recorded only after the actual calendar mutation. Re-open
        # review on changed evidence, not merely because the same flag remains.
        from app.services.workflow import review_signature
        updated, after, _, _ = load(db, athlete)
        row.proposal = {**row.proposal, "review_receipt": {
            "signature": review_signature(updated, after),
            "at": datetime.now(timezone.utc).isoformat(),
        }}
        db.commit()
    except (ValueError,IntegrityError,LookupError,HTTPException):
        db.rollback()
        raise HTTPException(409,"Calendar changed") from None
    return view(row,fp)
