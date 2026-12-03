# コンテナ2用Dockerfile
# ghcr.io/astral-sh/uv:debian をベースにする
# Python本体は uv 経由で高速インストール
FROM ghcr.io/astral-sh/uv:debian

RUN uv python install 3.12 \
    && ln -sf "$(uv python find 3.12)" /usr/local/bin/python

# PostgreSQL クライアントライブラリをインストール
RUN apt-get update && apt-get install -y \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY app.py .

# uv管理のPython 3.12でvenvを作成し、psycopg2 (PostgreSQL用Pythonドライバ)をインストール
RUN uv venv /app/.venv --python 3.12 \
    && uv pip install --python /app/.venv/bin/python psycopg2-binary
ENV PATH="/app/.venv/bin:$PATH"

EXPOSE 8000
CMD ["python", "app.py"]
