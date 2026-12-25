"""Fast path: one order -> prediction, without pandas or scikit-learn.

Why it exists. The three XGBoost models need about 3 ms for one order. The
reference path (clean_orders + base_features + ColumnTransformer) spends ten
times that building one-row DataFrames. This module repeats the same steps with
plain Python and NumPy, and calls the SAME boosters.

What it costs. The preparation logic now exists twice, so the two copies could
drift apart. The reference path stays the source of truth: it is the code the
model was trained with, and it still serves batches. `tests/test_fast_path.py`
fails if this module ever disagrees with it.

Everything learned from data (medians, one-hot categories, city centroids, the
conformal correction) is read from the saved model. Nothing is hard-coded here.
"""
from __future__ import annotations

import math
from datetime import datetime

import numpy as np
import xgboost as xgb

from deliveriq import config
from deliveriq.features.build import _time_of_day

NAN = float("nan")
_PEAK = frozenset(config.PEAK_HOURS)
_SENTINELS = frozenset(config.SENTINEL_RIDER_PROFILES)


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (lat1, lon1, lat2, lon2))
    a = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * 6371.0088 * math.asin(math.sqrt(min(max(a, 0.0), 1.0)))


def in_india(lat: float, lon: float) -> bool:
    return (config.INDIA_LAT[0] <= lat <= config.INDIA_LAT[1]
            and config.INDIA_LON[0] <= lon <= config.INDIA_LON[1])


def parse_hhmm(value: str) -> float:
    """Minutes after midnight, or NaN. '24:05' means 00:05, as in the raw data."""
    try:
        h, m = (int(p) for p in str(value).strip().split(":")[:2])
    except ValueError:
        return NAN
    return float((h * 60 + m) % 1440) if 0 <= h <= 24 and 0 <= m < 60 else NAN


def _num(v) -> float:
    return NAN if v is None else float(v)


def _txt(v) -> str | None:
    v = None if v is None else str(v).strip()
    return None if v in (None, "", "nan", "NaN") else v


class _Encoder:
    """Median imputation + one-hot encoding for one fitted pipeline."""

    def __init__(self, pipeline):
        pre = pipeline.named_steps["pre"]
        self.medians = pre.named_transformers_["num"].named_steps["impute"].statistics_.astype(float)
        self.slots, offset = [], len(self.medians)
        for categories in pre.named_transformers_["cat"].categories_:
            self.slots.append({c: offset + i for i, c in enumerate(categories)})
            offset += len(categories)
        self.width = offset
        # a copy, so that one thread per request does not slow the batch path
        self.booster = pipeline.named_steps["model"].get_booster().copy()
        self.booster.set_param({"nthread": 1})

    def matrix(self, numeric: np.ndarray, categorical: list[str]) -> np.ndarray:
        x = np.zeros((1, self.width))
        x[0, :len(self.medians)] = np.where(np.isnan(numeric), self.medians, numeric)
        for value, slot in zip(categorical, self.slots):
            j = slot.get(value)          # unknown category -> all zeros, as in training
            if j is not None:
                x[0, j] = 1.0
        return x


class FastPath:
    def __init__(self, bundle: dict, explainer):
        self.numeric, self.categorical = bundle["numeric"], bundle["categorical"]
        self.city_lat = bundle["city_reference"]["city_lat"]
        self.city_lon = bundle["city_reference"]["city_lon"]
        cqr = bundle["cqr80"]
        self.point, self.lo, self.hi = (_Encoder(p) for p in (bundle["point_model"], cqr.lo, cqr.hi))
        self.correction = cqr.q_
        groups = list(explainer.groups)
        self.factors = sorted(set(groups))
        self._factor_index = np.array([self.factors.index(g) for g in groups])

    # ------------------------------------------------------------------
    def features(self, o) -> tuple[np.ndarray, list[str], dict]:
        """Numeric values, categorical values, and the facts behind the warnings."""
        age, rating = _num(o.delivery_person_age), _num(o.delivery_person_rating)
        placeholder = (age, rating) in _SENTINELS
        if placeholder:
            age = rating = NAN
        if not 1 <= rating <= 5:         # also true for NaN
            rating = NAN

        minute = parse_hhmm(o.time_ordered)
        hour = math.floor(minute / 60) if minute == minute else NAN
        angle = 2 * math.pi * minute / 1440
        try:
            day = float(datetime.strptime(str(o.order_date).strip(), "%d-%m-%Y").weekday())
        except ValueError:
            day = NAN

        rlat, rlon, dlat, dlon = (abs(_num(v)) for v in (
            o.restaurant_latitude, o.restaurant_longitude, o.delivery_latitude, o.delivery_longitude))
        city = (o.city_code or "UNK").upper()
        located = in_india(rlat, rlon)
        off_lat, off_lon = (dlat - rlat, dlon - rlon) if located else (dlat, dlon)
        if not located:
            rlat, rlon = self.city_lat.get(city, NAN), self.city_lon.get(city, NAN)
        km = haversine_km(rlat, rlon, rlat + off_lat, rlon + off_lon) if rlat == rlat else NAN

        weather, traffic = _txt(o.weather_conditions), _txt(o.road_traffic_density)
        level = float(config.TRAFFIC_LEVEL.get(traffic, NAN))
        num = {
            "rider_age": age, "rider_rating": rating,
            "vehicle_condition": _num(o.vehicle_condition),
            "multiple_deliveries": _num(o.multiple_deliveries),
            "distance_km": km, "order_hour": hour,
            "hour_sin": math.sin(angle), "hour_cos": math.cos(angle),
            "day_of_week": day, "is_weekend": float(day >= 5), "is_peak_hour": float(hour in _PEAK),
            "traffic_level": level, "distance_x_traffic": km * level,
            "traffic_missing": float(traffic is None), "weather_missing": float(weather is None),
            "rider_profile_invalid": float(placeholder), "order_time_imputed": 0.0,
            "restaurant_coords_missing": float(not located),
        }
        cat = {
            "weather": weather, "traffic": traffic, "order_type": _txt(o.type_of_order),
            "vehicle_type": _txt(o.type_of_vehicle), "festival": _txt(o.festival),
            "city_type": _txt(o.city), "city_code": city if city.isalpha() and city.isascii() else None,
            "time_of_day": _time_of_day(hour),
        }
        facts = {
            "traffic_missing": traffic is None, "weather_missing": weather is None,
            "rider_missing": age != age or rating != rating,
            "restaurant_missing": not located, "distance_km": km,
        }
        return (np.array([num[c] for c in self.numeric], float),
                [cat[c] or "Missing" for c in self.categorical], facts)

    # ------------------------------------------------------------------
    def predict(self, numeric, categorical) -> tuple[float, float, float]:
        eta, a, b = (float(e.booster.inplace_predict(e.matrix(numeric, categorical))[0])
                     for e in (self.point, self.lo, self.hi))
        return eta, min(a, b) - self.correction, max(a, b) + self.correction

    def reasons(self, numeric, categorical, top: int = 3) -> list[dict]:
        """Exact TreeSHAP from XGBoost itself, summed back to readable factors."""
        x = xgb.DMatrix(self.point.matrix(numeric, categorical), nthread=1)
        values = self.point.booster.predict(x, pred_contribs=True)[0, :-1]
        grouped = np.bincount(self._factor_index, values, len(self.factors))
        order = np.argsort(-np.abs(grouped), kind="stable")[:top]
        return [{"factor": self.factors[i], "minutes": round(float(grouped[i]), 1)} for i in order]
