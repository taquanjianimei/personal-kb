FROM python:3.12-slim

ARG INSTALL_LOCAL_ASR=false

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 无 GPU 场景推荐用 faster-whisper（CTranslate2 CPU INT8，无需安装体积庞大的 PyTorch）
RUN if [ "$INSTALL_LOCAL_ASR" = "true" ]; then \
      pip install --no-cache-dir "faster-whisper>=1.1.0,<2.0.0"; \
    fi

COPY app.py .

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=10s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)" || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
