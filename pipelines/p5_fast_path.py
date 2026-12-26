"""Phase 5, part 2 - is the fast path identical, and how much faster is it?

Run:  python -m pipelines.p5_fast_path        (about 3 minutes)

1. Parity: every test-period order the API accepts (HH:MM clock) through both paths.
2. Latency inside Python, one order at a time.
3. Load over real HTTP against one server process, 1 and 8 clients.
   The reference path is reached through /v2/predict/batch with one order.

Outputs: outputs/v2/phase5/fast_path_{parity,latency,http}.csv
Timings depend on the machine; both paths are always measured in the same run.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from dataclasses import asdict

import httpx
import numpy as np
import pandas as pd

from deliveriq import config
from deliveriq.api.service import ETAService
from deliveriq.data.cleaning import load_clean, load_raw
from deliveriq.evaluation.splits import temporal_split
from pipelines.common import banner
from pipelines.p5_production import raw_to_input

PORT, SECONDS = 8123, 8


def percentiles(ts) -> dict:
    return {f"p{q}_ms": float(np.percentile(ts, q)) for q in (50, 95, 99)}


def load(path: str, body, clients: int) -> dict:
    ts, end = [], time.time() + SECONDS

    def work():
        with httpx.Client(base_url=f"http://127.0.0.1:{PORT}", trust_env=False, timeout=30) as c:
            while time.time() < end:
                t0 = time.perf_counter()
                c.post(path, json=body).raise_for_status()
                ts.append((time.perf_counter() - t0) * 1000)
    threads = [threading.Thread(target=work) for _ in range(clients)]
    [t.start() for t in threads], [t.join() for t in threads]
    return {"clients": clients, "requests_per_s": len(ts) / SECONDS, **percentiles(ts), "requests": len(ts)}


def main():
    out = config.phase_dir(5)
    clean, _ = load_clean()
    raw = load_raw()
    _, te, _, _ = temporal_split(clean)
    te = [i for i in te if ":" in str(raw.iloc[i].Time_Orderd)]
    orders = [raw_to_input(raw.iloc[i]) for i in te]
    svc = ETAService()

    banner("1. Parity on test-period orders")
    _, X = svc._features(orders)
    ref = np.c_[svc.model.predict(X), np.column_stack(svc.cqr.interval(X))]
    fast = np.array([svc.fast.predict(*svc.fast.features(o)[:2]) for o in orders])
    pick = np.random.default_rng(config.RANDOM_STATE).choice(len(orders), 1000, replace=False)
    r_ref = svc.explainer.reasons(X.iloc[pick], top=3)
    r_fast = [svc.fast.reasons(*svc.fast.features(orders[i])[:2]) for i in pick]
    parity = pd.Series({
        "orders": len(orders),
        "largest_eta_difference_min": float(np.abs(ref[:, 0] - fast[:, 0]).max()),
        "largest_range_difference_min": float(np.abs(ref[:, 1:] - fast[:, 1:]).max()),
        "orders_checked_for_reasons": len(pick),
        "same_top3_reasons_pct": float(np.mean([a == b for a, b in zip(r_ref, r_fast)]) * 100)})
    parity.to_csv(out / "fast_path_parity.csv", header=["value"])
    print(parity.to_string())

    banner("2. Latency inside Python, one order")
    rows = []
    for label, fn, n in [("reference, with reasons", lambda o: svc.predict([o]), 200),
                         ("reference, no reasons", lambda o: svc.predict([o], explain=False), 200),
                         ("fast, with reasons", svc.predict_one, 400),
                         ("fast, no reasons", lambda o: svc.predict_one(o, explain=False), 1000)]:
        ts = []
        for k in range(n + 10):
            t0 = time.perf_counter()
            fn(orders[k])
            ts.append((time.perf_counter() - t0) * 1000)
        rows.append({"path": label, **percentiles(ts[10:]), "n": n})
    lat = pd.DataFrame(rows)
    lat.to_csv(out / "fast_path_latency.csv", index=False)
    print(lat.round(2).to_string(index=False))

    banner("3. HTTP, one server process")
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "deliveriq.api.app:app", "--port", str(PORT),
                               "--log-level", "warning"], env={**os.environ, "RATE_LIMIT_PER_MIN": "1000000"},
                              stdout=subprocess.DEVNULL, cwd=config.ROOT)
    try:
        for _ in range(60):
            try:
                httpx.get(f"http://127.0.0.1:{PORT}/health", trust_env=False, timeout=30).raise_for_status()
                break
            except httpx.HTTPError:
                time.sleep(1)
        one, rows = asdict(orders[0]), []
        one.pop("extra")
        for label, path, body in [("reference, with reasons", "/v2/predict/batch", [one]),
                                  ("fast, with reasons", "/v2/predict", one),
                                  ("fast, no reasons", "/v2/predict?explain=false", one)]:
            load(path, body, 1) if not rows else None          # warm-up
            rows += [{"path": label, **load(path, body, c)} for c in (1, 8)]
    finally:
        server.terminate()
        server.wait()
    http = pd.DataFrame(rows)
    http.to_csv(out / "fast_path_http.csv", index=False)
    print(http.round(1).to_string(index=False))


if __name__ == "__main__":
    main()
