# DeliverIQ API image: serves the model saved in models/v2/ (already committed).
#   docker build -t deliveriq .
#   docker run -p 8002:8002 deliveriq
# Built and exercised on every push by .github/workflows/tests.yml.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    OMP_NUM_THREADS=1 \
    PORT=8002

# libgomp is needed by xgboost
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements-serve.txt .
RUN pip install --no-cache-dir -r requirements-serve.txt

COPY deliveriq/ deliveriq/
COPY frontend/v2/ frontend/v2/
COPY models/v2/final_bundle.joblib models/v2/fallback.json models/v2/

RUN useradd --create-home appuser
USER appuser

EXPOSE 8002
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD python -c "import os, urllib.request as u; u.urlopen('http://localhost:' + os.environ['PORT'] + '/health')"

# Hosting platforms choose the port through $PORT. One worker: a second one takes
# memory from about 350 to 620 MB, which does not fit a 512 MB instance.
CMD ["sh", "-c", "exec uvicorn deliveriq.api.app:app --host 0.0.0.0 --port $PORT --workers 1"]
