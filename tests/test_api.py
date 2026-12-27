"""End-to-end API checks (needs models/v2/final_bundle.joblib)."""
import pytest
from fastapi.testclient import TestClient

from deliveriq import config

pytestmark = pytest.mark.skipif(not (config.MODEL_DIR / "final_bundle.joblib").exists(),
                                reason="run python -m pipelines.p2_models first")

ORDER = {
    "restaurant_latitude": 12.914264, "restaurant_longitude": 77.6784,
    "delivery_latitude": 13.004264, "delivery_longitude": 77.7684,
    "order_date": "25-03-2022", "time_ordered": "19:45", "city_code": "BANG",
    "delivery_person_age": 27, "delivery_person_rating": 4.7,
    "vehicle_condition": 2, "multiple_deliveries": 1,
    "weather_conditions": "Cloudy", "road_traffic_density": "Jam",
}


@pytest.fixture(scope="module")
def client():
    from deliveriq.api.app import app, service
    service()
    return TestClient(app)


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_predict_shape(client):
    r = client.post("/v2/predict", json=ORDER)
    assert r.status_code == 200
    d = r.json()
    lo, hi = d["eta_range_80"]
    assert lo <= d["eta_minutes"] <= hi
    assert 5 < d["eta_minutes"] < 60
    assert len(d["top_reasons"]) == 3
    assert d["source"] == "model"


def test_jam_slower_than_low(client):
    low = client.post("/v2/predict", json={**ORDER, "road_traffic_density": "Low",
                                           "time_ordered": "09:30"}).json()
    jam = client.post("/v2/predict", json=ORDER).json()
    assert jam["eta_minutes"] > low["eta_minutes"]


def test_unknown_traffic_widens_range(client):
    known = client.post("/v2/predict", json=ORDER).json()
    unknown = client.post("/v2/predict", json={**ORDER, "road_traffic_density": None}).json()
    w = lambda d: d["eta_range_80"][1] - d["eta_range_80"][0]
    assert w(unknown) > w(known)
    assert any("traffic unknown" in m for m in unknown["warnings"])


def test_zero_coordinates_use_city_centre(client):
    d = client.post("/v2/predict", json={**ORDER, "restaurant_latitude": 0, "restaurant_longitude": 0,
                                         "delivery_latitude": 0.09, "delivery_longitude": 0.09}).json()
    assert any("city centre" in m for m in d["warnings"])
    assert 5 < d["eta_minutes"] < 60


def test_validation_errors(client):
    assert client.post("/v2/predict", json={**ORDER, "road_traffic_density": "Heavy"}).status_code == 422
    assert client.post("/v2/predict", json={**ORDER, "order_date": "2022-03-25"}).status_code == 422
    assert client.post("/v2/predict", json={**ORDER, "delivery_person_rating": 6}).status_code == 422


def test_batch_without_reasons_gives_the_same_times(client):
    orders = [ORDER, {**ORDER, "road_traffic_density": None}]
    full = client.post("/v2/predict/batch", json=orders).json()
    quick = client.post("/v2/predict/batch?explain=false", json=orders).json()
    assert all(r["top_reasons"] for r in full) and not any(r["top_reasons"] for r in quick)
    for key in ("eta_minutes", "eta_range_80", "warnings"):
        assert [r[key] for r in full] == [r[key] for r in quick]


def test_batch(client):
    r = client.post("/v2/predict/batch", json=[ORDER, {**ORDER, "road_traffic_density": "Low"}])
    assert r.status_code == 200 and len(r.json()) == 2


def test_reasons_are_optional(client):
    full = client.post("/v2/predict", json=ORDER).json()
    quick = client.post("/v2/predict?explain=false", json=ORDER).json()
    assert quick["top_reasons"] == [] and len(full["top_reasons"]) == 3
    assert quick["eta_minutes"] == full["eta_minutes"] and quick["eta_range_80"] == full["eta_range_80"]


def test_beyond_trained_distance_gives_no_range(client):
    d = client.post("/v2/predict", json={**ORDER, "delivery_latitude": 13.32,
                                         "delivery_longitude": 77.95}).json()
    assert d["eta_range_80"] is None
    assert any("beyond the 21 km" in m for m in d["warnings"])


def test_restaurant_unknown_but_customer_known(client):
    d = client.post("/v2/predict", json={**ORDER, "restaurant_latitude": 0,
                                         "restaurant_longitude": 0}).json()
    assert "distance unknown" in d["warnings"] and d["eta_range_80"] is not None


@pytest.mark.parametrize("change", [
    {"time_ordered": "99:99"}, {"order_date": "31-02-2022"},
    {"delivery_latitude": 10, "delivery_longitude": -150},
    {"restaurant_latitude": 28.61, "restaurant_longitude": 77.21},     # Delhi to Bangalore
])
def test_impossible_input_is_rejected(client, change):
    assert client.post("/v2/predict", json={**ORDER, **change}).status_code == 422


# ---- failure behaviour ---------------------------------------------------
def test_corrupt_model_file_falls_back(tmp_path):
    from deliveriq.api.service import FALLBACK_PATH, ETAService, OrderInput
    bad = tmp_path / "final_bundle.joblib"
    bad.write_bytes(b"not a model")
    svc = ETAService(bad, FALLBACK_PATH)
    assert svc.load_error
    for d in (svc.predict_one(OrderInput(**ORDER)), svc.predict([OrderInput(**ORDER)])[0]):
        assert d["source"] == "fallback" and d["eta_minutes"] == 31      # Jam median
        lo, hi = d["eta_range_80"]
        assert lo < d["eta_minutes"] < hi


def test_model_error_during_a_request_falls_back(client, monkeypatch):
    from deliveriq.api import app as api

    def boom(*a, **k):
        raise RuntimeError("model error")
    monkeypatch.setattr(api.service().fast, "predict", boom)
    r = client.post("/v2/predict", json=ORDER)
    assert r.status_code == 200 and r.json()["source"] == "fallback"
    assert "model error" not in r.text                                    # no internals leaked


def test_request_log_and_rate_limit(capsys):
    import json

    from fastapi import FastAPI, Request

    from deliveriq.api.ops import OpsMiddleware
    app = FastAPI()
    app.add_middleware(OpsMiddleware, per_minute=2)

    @app.post("/v2/x")
    def x(request: Request):
        request.state.log = {"source": "fallback"}
        return {}
    c = TestClient(app)
    assert [c.post("/v2/x").status_code for _ in range(3)] == [200, 200, 429]
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert lines[0]["source"] == "fallback" and lines[2]["status"] == 429


def test_many_first_requests_load_the_model_once(monkeypatch):
    import time
    from concurrent.futures import ThreadPoolExecutor

    from deliveriq.api import app as api
    loads = []

    class SlowService:
        def __init__(self):
            loads.append(1)
            time.sleep(0.05)

    monkeypatch.setattr("deliveriq.api.service.ETAService", SlowService)
    api._load.cache_clear()
    try:
        with ThreadPoolExecutor(8) as pool:
            services = list(pool.map(lambda _: api.service(), range(8)))
    finally:
        api._load.cache_clear()
    assert len(loads) == 1 and len({id(s) for s in services}) == 1


def test_page_opens_while_the_model_is_loading(client):
    """A free host answers visitors with 502 if nothing listens for half a minute."""
    from deliveriq.api import app as api
    api._load.cache_clear()
    try:
        r = client.get("/health")
        assert r.status_code == 503 and r.json()["status"] == "starting"
        assert client.get("/").status_code == 200
    finally:
        api.service()
    assert client.get("/health").json()["status"] == "ok"
