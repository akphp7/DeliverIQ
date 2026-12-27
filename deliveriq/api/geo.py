"""Small checks on places and times. Standard library only, so the API can import
them and open its port before the heavy model libraries are loaded."""
from __future__ import annotations

import math

from deliveriq import config

NAN = float("nan")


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
