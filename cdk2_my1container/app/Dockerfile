# ベースイメージ: uv 同梱の Debian
FROM ghcr.io/astral-sh/uv:debian

WORKDIR /app

# 依存ファイルをコピーして install（キャッシュ効率のため先にコピー）
COPY pyproject.toml ./
RUN uv sync --no-dev

# アプリ本体をコピー
COPY main.py ./

# uv の仮想環境内の uvicorn を直接実行
CMD ["uv", "run", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080"]
