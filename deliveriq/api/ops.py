"""Request logging and rate limiting for the API. Nothing here touches the model."""
from __future__ import annotations

import json
import os
import time
from collections import deque

RATE_LIMIT_PER_MIN = int(os.environ.get("RATE_LIMIT_PER_MIN", "300"))


class OpsMiddleware:
    """One JSON line per prediction request on stdout, plus a per-client limit.

    stdout, not a file: container disks are wiped on restart, and hosting
    platforms collect stdout. Endpoints add `source` and `warnings` through
    `request.state.log`, so the fallback rate can be counted from the log.
    Order details are not logged.

    The limiter is a demo safeguard, not security: it lives in one process, and
    X-Forwarded-For can be faked. At scale this belongs at the gateway.
    """

    def __init__(self, app, per_minute: int = RATE_LIMIT_PER_MIN):
        self.app, self.per_minute = app, per_minute
        self.hits: dict[str, deque] = {}

    def _allowed(self, scope) -> bool:
        forwarded = dict(scope["headers"]).get(b"x-forwarded-for", b"").decode("latin-1")
        client = forwarded.split(",")[0].strip() or (scope.get("client") or ("unknown",))[0]
        now = time.monotonic()
        if len(self.hits) > 10_000:
            self.hits.clear()
        q = self.hits.setdefault(client, deque())
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= self.per_minute:
            return False
        q.append(now)
        return True

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/v2/"):
            return await self.app(scope, receive, send)
        start, status = time.perf_counter(), 500

        async def record(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            if self._allowed(scope):
                await self.app(scope, receive, record)
            else:
                body = json.dumps({"detail": f"limit is {self.per_minute} requests a minute"}).encode()
                await record({"type": "http.response.start", "status": 429, "headers": [
                    (b"content-type", b"application/json"), (b"retry-after", b"60")]})
                await record({"type": "http.response.body", "body": body})
        finally:
            print(json.dumps({
                "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "path": scope["path"],
                "status": status, "latency_ms": round((time.perf_counter() - start) * 1000, 2),
                **scope.get("state", {}).get("log", {})}), flush=True)
