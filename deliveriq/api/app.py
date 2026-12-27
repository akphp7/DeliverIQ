"""DeliverIQ v2 API (FastAPI).

Run from the project root:
    uvicorn deliveriq.api.app:app --port 8002
Then open http://localhost:8002 (UI) or http://localhost:8002/docs (Swagger).
The v1 API (api/main.py, port 8001) is unchanged.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime
from functools import lru_cache
from threading import Lock, Thread
from typing import TYPE_CHECKING, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator, model_validator

from deliveriq import config
from deliveriq.api.geo import haversine_km, in_india, parse_hhmm
from deliveriq.api.ops import OpsMiddleware
from deliveriq.config import MODEL_VERSION

if TYPE_CHECKING:                          # imported when the model loads, see _load()
    from deliveriq.api.service import ETAService, OrderInput


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Open the port at once and load the model in the background.

    On a tenth of a CPU the load takes about half a minute. A host that sees no open
    port for that long answers visitors with 502. Predictions wait for the model.
    """
    Thread(target=service, daemon=True).start()
    yield


app = FastAPI(title="DeliverIQ ETA API v2", version="2.0.0", lifespan=lifespan,
              description="Order-time ETA with an 80% range and the top reasons.")

UI_DIR = config.ROOT / "frontend" / "v2"
app.add_middleware(OpsMiddleware)
app.mount("/static", StaticFiles(directory=UI_DIR), name="static")

MAX_PLAUSIBLE_KM = 100.0

TRAFFIC = {"Low", "Medium", "High", "Jam"}
WEATHER = {"Sunny", "Cloudy", "Fog", "Windy", "Stormy", "Sandstorms"}


class OrderRequest(BaseModel):
    restaurant_latitude: float = Field(..., examples=[12.914264])
    restaurant_longitude: float = Field(..., examples=[77.6784])
    delivery_latitude: float = Field(..., examples=[13.004264])
    delivery_longitude: float = Field(..., examples=[77.7684])
    order_date: str = Field(..., pattern=r"^\d{2}-\d{2}-\d{4}$", examples=["25-03-2022"])
    time_ordered: str = Field(..., pattern=r"^\d{1,2}:\d{2}$", examples=["19:45"])
    city_code: Optional[str] = Field(None, examples=["BANG"])
    delivery_person_age: Optional[float] = Field(None, ge=18, le=70, examples=[27])
    delivery_person_rating: Optional[float] = Field(None, ge=1, le=5, examples=[4.7])
    vehicle_condition: Optional[float] = Field(None, ge=0, le=3, examples=[2])
    multiple_deliveries: Optional[float] = Field(None, ge=0, le=5, examples=[1])
    weather_conditions: Optional[str] = Field(None, examples=["Cloudy"])
    road_traffic_density: Optional[str] = Field(None, examples=["Jam"])
    type_of_order: str = "Meal"
    type_of_vehicle: str = "motorcycle"
    festival: str = "No"
    city: Optional[str] = "Metropolitian"

    @field_validator("road_traffic_density")
    @classmethod
    def _traffic(cls, v):
        if v is not None and v not in TRAFFIC:
            raise ValueError(f"must be one of {sorted(TRAFFIC)} or null")
        return v

    @field_validator("weather_conditions")
    @classmethod
    def _weather(cls, v):
        if v is not None and v not in WEATHER:
            raise ValueError(f"must be one of {sorted(WEATHER)} or null")
        return v


    @field_validator("order_date")
    @classmethod
    def _date(cls, v):
        try:
            datetime.strptime(v, "%d-%m-%Y")
        except ValueError:
            raise ValueError("not a real calendar date (DD-MM-YYYY)")
        return v

    @field_validator("time_ordered")
    @classmethod
    def _time(cls, v):
        if parse_hhmm(v) != parse_hhmm(v):
            raise ValueError("not a real clock time (HH:MM)")
        return v

    @model_validator(mode="after")
    def _locations(self):
        """Reject wrong coordinates, but let a missing restaurant through.

        (0, 0) is how the dataset records a missing restaurant (3,640 rows). The
        service repairs it with the city centre, so it is not an error here.
        """
        r = (self.restaurant_latitude, self.restaurant_longitude)
        d = (self.delivery_latitude, self.delivery_longitude)
        if r == (0, 0):
            if not in_india(*d) and max(abs(d[0]), abs(d[1])) > 1:
                raise ValueError("delivery location is outside India")
            return self
        if not in_india(*r):
            raise ValueError("restaurant is outside India; send (0, 0) if it is unknown")
        if not in_india(*d):
            raise ValueError("delivery location is outside India")
        km = haversine_km(*r, *d)
        if km > MAX_PLAUSIBLE_KM:
            raise ValueError(f"restaurant and customer are {km:.0f} km apart, "
                             f"which is not a food delivery")
        return self


class Reason(BaseModel):
    factor: str
    minutes: float


class ETAResponse(BaseModel):
    eta_minutes: float
    eta_range_80: Optional[list[float]]   # null when the order is outside the trained range
    top_reasons: list[Reason]
    baseline_minutes: float
    warnings: list[str]
    source: str
    model_version: str
    latency_ms: float


_loading = Lock()


@lru_cache(maxsize=1)
def _load() -> ETAService:
    from deliveriq.api.service import ETAService
    return ETAService()


def service() -> ETAService:
    """The one shared service. lru_cache alone does not stop several first requests
    from each loading a copy: 6 at once took 890 MB, on a host with 512 MB."""
    with _loading:
        return _load()


def _to_input(req: OrderRequest) -> OrderInput:
    from deliveriq.api.service import OrderInput
    order = OrderInput(**req.model_dump())
    if (order.restaurant_latitude, order.restaurant_longitude) == (0, 0) \
            and in_india(order.delivery_latitude, order.delivery_longitude):
        # Restaurant unknown, customer known. The dataset stores an offset from the
        # restaurant in this case; a real position is not an offset, so the distance
        # is unknown and the model uses its trained default.
        order.delivery_latitude = order.delivery_longitude = float("nan")
    return order


def _note(request: Request, results: list[dict]) -> None:
    """Fields added to this request's log line."""
    request.state.log = {"orders": len(results), "source": results[0]["source"],
                         "warnings": sum(len(r["warnings"]) for r in results)}


@app.get("/", include_in_schema=False)
def home():
    return FileResponse(UI_DIR / "index.html")


@app.get("/health")
def health():
    """200 while the service can answer; `degraded` means fallback answers only.
    503 `starting` while the model loads. Never waits, so a checker is not left hanging."""
    if not _load.cache_info().currsize:
        return JSONResponse({"status": "starting", "model_version": MODEL_VERSION}, 503)
    err = service().load_error
    return {"status": "degraded" if err else "ok", "model_version": MODEL_VERSION,
            **({"error": err} if err else {})}


@app.get("/model-info")
def model_info():
    if service().load_error:
        raise HTTPException(503, "model not loaded; predictions use the fallback")
    b = service().bundle
    return {"model_version": MODEL_VERSION, "point_model": b["point_model_name"],
            "params": b["xgb_params"], "train_period": b["train_period"],
            "test_metrics": {k: round(float(v), 3) for k, v in b["test_metrics"].items()},
            "interval": "CQR 80% (conformalized XGBoost quantiles)",
            "features": {"numeric": b["numeric"], "categorical": b["categorical"]}}


@app.post("/v2/predict", response_model=ETAResponse)
def predict(req: OrderRequest, request: Request, explain: bool = True):
    """One order. `?explain=false` skips the SHAP reasons, the slowest step."""
    result = service().predict_one(_to_input(req), explain=explain)
    _note(request, [result])
    return result


@app.post("/v2/predict/batch", response_model=list[ETAResponse])
def predict_batch(reqs: list[OrderRequest], request: Request, explain: bool = True):
    """Up to 500 orders. `?explain=false` skips the SHAP reasons, the slowest step."""
    if not reqs or len(reqs) > 500:
        raise HTTPException(422, "send between 1 and 500 orders")
    results = service().predict([_to_input(r) for r in reqs], explain=explain)
    _note(request, results)
    return results
