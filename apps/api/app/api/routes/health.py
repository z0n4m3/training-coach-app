from fastapi import APIRouter

router = APIRouter()


@router.get("/health")
def health():
    return {"status": "ok", "stage": "MVP11"}


@router.get("/ready")
def ready():
    """Local readiness probe; never calls paid or external services."""
    from sqlalchemy import text
    from sqlalchemy.exc import SQLAlchemyError
    from fastapi.responses import JSONResponse
    from app.db.session import engine

    try:
        with engine.connect() as conn:
            version = conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
        if version != "0021_test_lab_capture":
            return JSONResponse(status_code=503, content={"status": "migration_required"})
    except SQLAlchemyError:
        return JSONResponse(status_code=503, content={"status": "database_unavailable"})
    return {"status": "ready", "schema": version}
