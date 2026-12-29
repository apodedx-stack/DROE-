# Portable, vendor-neutral DROE Training Worker container
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DROE_WORKER_HOST=0.0.0.0 \
    DROE_WORKER_PORT=8090 \
    DROE_WORKER_DATA_DIR=/var/lib/droe-worker \
    DROE_WORKER_REQUIRE_AUTH=true

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Optional: build with --build-arg INSTALL_ML=true on GPU hosts
ARG INSTALL_ML=false
COPY requirements-ml.txt ./
RUN if [ "$INSTALL_ML" = "true" ]; then pip install --no-cache-dir -r requirements-ml.txt; fi

COPY worker ./worker

RUN useradd --create-home --uid 10001 droe \
    && mkdir -p /var/lib/droe-worker \
    && chown -R droe:droe /app /var/lib/droe-worker

USER droe
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/v1/health', timeout=3)"

CMD ["uvicorn", "worker.app:app", "--host", "0.0.0.0", "--port", "8090"]
