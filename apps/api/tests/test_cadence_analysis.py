import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes.cadence import router

app = FastAPI()
app.include_router(router)
client = TestClient(app)
URL = "/v1/cadence/analyze"
TARGET = {"mode": "range", "intent": "low_cadence", "min_rpm": 55, "max_rpm": 65}


def request_data(**changes):
    return {
        "start_s": 1,
        "end_s": 5,
        "cadence_rpm": [90, 55, 65, 66, 0, 60],
        "target": TARGET,
        **changes,
    }


def test_only_selected_seconds_count_and_bounds_are_inclusive():
    result = client.post(URL, json=request_data())
    assert result.status_code == 200
    assert result.json() == {
        "status": "complete", "duration_s": 4, "observed_s": 4,
        "missing_s": 0, "coverage_ratio": 1,
        "in_range_s": 2, "in_range_ratio": 0.5,
    }


def test_gaps_and_truncated_recording_are_unknown():
    data = request_data(cadence_rpm=[80, 60, None, 70])
    result = client.post(URL, json=data).json()
    assert result["status"] == "partial"
    assert result["missing_s"] == 2
    assert result["coverage_ratio"] == 0.5
    assert result["in_range_ratio"] == 0.5


@pytest.mark.parametrize("samples", [[], [60], [60, None, None, None, None]])
def test_no_data_is_not_failure(samples):
    result = client.post(URL, json=request_data(cadence_rpm=samples)).json()
    assert result["status"] == "no_data"
    assert result["in_range_s"] is result["in_range_ratio"] is None


@pytest.mark.parametrize("target", [None, {"mode": "self_selected"}])
def test_free_cadence_is_never_scored(target):
    data = request_data(target=target)
    if target is None:
        del data["target"]
    result = client.post(URL, json=data).json()
    assert result["status"] == "not_applicable"
    assert result["in_range_s"] is result["in_range_ratio"] is None


@pytest.mark.parametrize("changes", [
    {"start_s": -1}, {"end_s": 1}, {"start_s": 1.5},
    {"cadence_rpm": [True]}, {"cadence_rpm": [-1]}, {"cadence_rpm": [251]},
    {"target": {"mode": []}}, {"target": {**TARGET, "intent": {}}},
    {"target": {**TARGET, "min_rpm": "NaN"}},
    {"target": {"mode": "self_selected", "intent": "custom"}},
])
def test_invalid_inputs_return_validation_error(changes):
    assert client.post(URL, json=request_data(**changes)).status_code == 422
