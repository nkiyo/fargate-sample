# 既存の ghcr.io/astral-sh/uv:debian をベースにする(pull不要)
# Python本体は uv 経由で高速インストール
FROM ghcr.io/astral-sh/uv:debian

RUN uv python install 3.12 \
    && ln -sf "$(uv python find 3.12)" /usr/local/bin/python

WORKDIR /app
COPY app.py .

EXPOSE 8000
CMD ["python", "app.py"]
