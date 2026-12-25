"""The fast path must give the same answers as the reference path."""
from dataclasses import replace

import numpy as np
import pytest

from deliveriq import config
from deliveriq.data.cleaning import load_raw
from pipelines.p5_production import raw_to_input

pytestmark = pytest.mark.skipif(not (config.MODEL_DIR / "final_bundle.joblib").exists(),
                                reason="run python -m pipelines.p2_models first")


@pytest.fixture(scope="module")
def svc():
    from deliveriq.api.service import ETAService
    return ETAService()


@pytest.fixture(scope="module")
def orders():
    raw = load_raw()
    raw = raw[raw["Time_Orderd"].astype(str).str.contains(":")]
    return [raw_to_input(r) for _, r in raw.sample(400, random_state=config.RANDOM_STATE).iterrows()]


def same(svc, orders):
    for o, ref in zip(orders, svc.predict(orders)):
        fast = svc.predict_one(o)
        assert {k: v for k, v in fast.items() if k != "latency_ms"} == \
               {k: v for k, v in ref.items() if k != "latency_ms"}, o


def test_same_answers_on_real_orders(svc, orders):
    same(svc, orders)


def test_same_encoded_matrix(svc, orders):
    """Compares all 71 model inputs, which catches drift that rounding could hide."""
    _, X = svc._features(orders)
    ref = svc.model.named_steps["pre"].transform(X)
    fast = np.vstack([svc.fast.point.matrix(*svc.fast.features(o)[:2]) for o in orders])
    np.testing.assert_allclose(fast, ref, rtol=0, atol=1e-9)


@pytest.mark.parametrize("change", [
    {"road_traffic_density": None}, {"weather_conditions": None},
    {"delivery_person_age": None}, {"delivery_person_rating": None},
    {"delivery_person_age": 50, "delivery_person_rating": 6},      # placeholder rider
    {"vehicle_condition": None, "multiple_deliveries": None},
    {"restaurant_latitude": 0, "restaurant_longitude": 0,
     "delivery_latitude": 0.09, "delivery_longitude": 0.09},       # missing restaurant
    {"delivery_latitude": float("nan"), "delivery_longitude": float("nan")},
    {"city_code": "ZZZ"}, {"city_code": None}, {"city_code": "bang"},
    {"time_ordered": "24:05"}, {"time_ordered": "0:00"}, {"time_ordered": "9:05"},
    {"type_of_vehicle": "helicopter"}, {"festival": "", "city": None},
    {"delivery_latitude": 13.4, "delivery_longitude": 78.1},       # beyond the trained range
], ids=lambda c: "+".join(c))
def test_same_answers_on_edge_cases(svc, change):
    from deliveriq.api.service import OrderInput
    from tests.test_api import ORDER
    same(svc, [replace(OrderInput(**ORDER), **change)])


def test_same_distance_formula():
    from deliveriq.api.fast import haversine_km
    from deliveriq.data.cleaning import _haversine_km
    a = (12.91, 77.67, 13.32, 77.95)
    assert haversine_km(*a) == pytest.approx(float(_haversine_km(*a)), abs=1e-9)
