"""ETA prediction service used by the v2 API (and by the tests).

One order in -> ETA, 80% range, top reasons, warnings.

Two paths, same answers:
  * `predict`      reference path, the cleaning and feature code used in training;
                   serves batches.
  * `predict_one`  fast path (deliveriq/api/fast.py) for a single order.
`tests/test_fast_path.py` checks that they agree.

If the model fails, or cannot be loaded at all, a rule-based fallback answers
instead of an error.
"""
from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field

import joblib
import pandas as pd

from deliveriq import config
from deliveriq.api.fast import FastPath, haversine_km
from deliveriq.data.cleaning import clean_orders
from deliveriq.features.build import base_features
from deliveriq.models.explain import GroupedShap

log = logging.getLogger(__name__)

BUNDLE_PATH = config.MODEL_DIR / "final_bundle.joblib"
FALLBACK_PATH = config.MODEL_DIR / "fallback.json"
MODEL_VERSION = "deliveriq-v2-xgb-cqr"

# Longest delivery in the training period: 20.97 km. Trees return one constant
# beyond it, so neither the ETA nor its range is supported by data there.
MAX_TRAINED_KM = 21.0


@dataclass
class OrderInput:
    restaurant_latitude: float
    restaurant_longitude: float
    delivery_latitude: float
    delivery_longitude: float
    order_date: str                       # DD-MM-YYYY
    time_ordered: str                     # HH:MM
    city_code: str | None = None          # e.g. "BANG"; needed only if coordinates are missing
    delivery_person_age: float | None = None
    delivery_person_rating: float | None = None
    vehicle_condition: float | None = None
    multiple_deliveries: float | None = None
    weather_conditions: str | None = None
    road_traffic_density: str | None = None
    type_of_order: str = "Meal"
    type_of_vehicle: str = "motorcycle"
    festival: str = "No"
    city: str | None = "Metropolitian"
    extra: dict = field(default_factory=dict)

    def to_raw(self, i: int = 0) -> dict:
        city = (self.city_code or "UNK").upper()
        return {
            "ID": f"req{i}", "Delivery_person_ID": f"{city}RES00DEL00",
            "Delivery_person_Age": self.delivery_person_age,
            "Delivery_person_Ratings": self.delivery_person_rating,
            "Restaurant_latitude": self.restaurant_latitude,
            "Restaurant_longitude": self.restaurant_longitude,
            "Delivery_location_latitude": self.delivery_latitude,
            "Delivery_location_longitude": self.delivery_longitude,
            "Order_Date": self.order_date, "Time_Orderd": self.time_ordered,
            "Time_Order_picked": None,            # unknown at order time, never used
            "Weather_conditions": self.weather_conditions,
            "Road_traffic_density": self.road_traffic_density,
            "Vehicle_condition": self.vehicle_condition,
            "Type_of_order": self.type_of_order, "Type_of_vehicle": self.type_of_vehicle,
            "multiple_deliveries": self.multiple_deliveries,
            "Festival": self.festival, "City": self.city,
            "Time_taken (min)": None,
        }


class ETAService:
    def __init__(self, bundle_path=BUNDLE_PATH, fallback_path=FALLBACK_PATH):
        self.fallback = (json.loads(fallback_path.read_text()) if fallback_path.exists()
                         else {"global_median": 26.0, "median_by_traffic": {}, "half_width_80": 11.0})
        self.load_error: str | None = None
        try:
            self.bundle = joblib.load(bundle_path)
            self.model = self.bundle["point_model"]
            self.cqr = self.bundle["cqr80"]
            self.reference = self.bundle["city_reference"]
            self.explainer = GroupedShap(self.model, self.bundle["categorical"])
            self.fast = FastPath(self.bundle, self.explainer)
            self.base_value = self.explainer.base_value
        except Exception as exc:                      # answer from the fallback, never go dark
            log.exception("model bundle could not be loaded")
            self.load_error = type(exc).__name__
            self.base_value = self.fallback["global_median"]

    # ---- shared response: both paths and the fallback end here -----------
    def _respond(self, eta, low, high, reasons, facts, source, ms) -> dict:
        eta = float(max(eta, 1.0))
        low, high = float(max(1.0, min(low, eta))), float(max(high, eta))
        km = facts["distance_km"]
        beyond = km == km and km > MAX_TRAINED_KM and source == "model"
        w = []
        if facts["traffic_missing"]:
            w.append("traffic unknown: range widened" if source == "model" else "traffic unknown")
        if facts["weather_missing"]:
            w.append("weather unknown")
        if facts["rider_missing"]:
            w.append("rider profile missing or invalid")
        if facts["restaurant_missing"]:
            w.append("restaurant location invalid" + (": city centre used" if km == km else ""))
        if km != km:
            w.append("distance unknown")
        if beyond:
            w.append(f"distance {km:.1f} km is beyond the {MAX_TRAINED_KM:.0f} km the model was "
                     f"trained on: the ETA is probably too low and no range is given")
        elif high - low > 15:
            w.append("low confidence: wide range")
        return {
            "eta_minutes": round(eta, 1),
            "eta_range_80": None if beyond else [round(low, 1), round(high, 1)],
            "top_reasons": reasons,
            "baseline_minutes": round(self.base_value, 1),
            "warnings": w, "source": source, "model_version": MODEL_VERSION,
            "latency_ms": round(ms, 2),
        }

    def _fallback(self, o: OrderInput, t0: float) -> dict:
        """Training median for the traffic level. Needs no model and no features."""
        eta = float(self.fallback["median_by_traffic"].get(
            o.road_traffic_density, self.fallback["global_median"]))
        half = float(self.fallback.get("half_width_80", 11.0))
        lat, lon = abs(o.restaurant_latitude), abs(o.restaurant_longitude)
        facts = {
            "traffic_missing": o.road_traffic_density is None,
            "weather_missing": o.weather_conditions is None,
            "rider_missing": o.delivery_person_age is None or o.delivery_person_rating is None,
            "restaurant_missing": False,
            "distance_km": haversine_km(lat, lon, abs(o.delivery_latitude), abs(o.delivery_longitude)),
        }
        return self._respond(eta, eta - half, eta + half, [], facts, "fallback",
                             (time.perf_counter() - t0) * 1000)

    # ---- reference path (batches) ----------------------------------------
    def _features(self, orders: list[OrderInput]) -> tuple[pd.DataFrame, pd.DataFrame]:
        raw = pd.DataFrame([o.to_raw(i) for i, o in enumerate(orders)])
        clean, _ = clean_orders(raw, reference=self.reference)
        return clean, base_features(clean)

    def predict(self, orders: list[OrderInput], explain: bool = True) -> list[dict]:
        t0 = time.perf_counter()
        try:
            clean, X = self._features(orders)
            eta = self.model.predict(X)
            lo, hi = self.cqr.interval(X)
            reasons = self.explainer.reasons(X, top=3) if explain else [[] for _ in orders]
        except Exception:                             # graceful degradation
            log.exception("reference path failed, using the fallback")
            return [self._fallback(o, t0) for o in orders]
        ms = (time.perf_counter() - t0) * 1000 / len(orders)
        out = []
        for i in range(len(orders)):
            c = clean.iloc[i]
            facts = {
                "traffic_missing": bool(c["traffic_missing"]),
                "weather_missing": bool(c["weather_missing"]),
                "rider_missing": bool(pd.isna(c["rider_age"]) or pd.isna(c["rider_rating"])),
                "restaurant_missing": bool(c["restaurant_coords_missing"]),
                "distance_km": float(c["distance_km"]),
            }
            out.append(self._respond(eta[i], lo[i], hi[i], reasons[i], facts, "model", ms))
        return out

    # ---- fast path (single orders) ---------------------------------------
    def predict_one(self, order: OrderInput, explain: bool = True) -> dict:
        t0 = time.perf_counter()
        try:
            num, cat, facts = self.fast.features(order)
            eta, lo, hi = self.fast.predict(num, cat)
            reasons = self.fast.reasons(num, cat) if explain else []
        except Exception:
            log.exception("fast path failed, using the fallback")
            return self._fallback(order, t0)
        return self._respond(eta, lo, hi, reasons, facts, "model", (time.perf_counter() - t0) * 1000)
