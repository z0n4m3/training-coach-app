import pytest
from app.core.config import settings

@pytest.fixture(autouse=True)
def offline_research(monkeypatch):
    # CI must never need the external research service.
    monkeypatch.setattr(settings, "research_enabled", False)
