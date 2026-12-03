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

# psycopg2 (PostgreSQL用Pythonドライバ)をインストール
RUN python -m pip install psycopg2-binary

EXPOSE 8000
CMD ["python", "app.py"]
