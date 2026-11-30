from fastapi import FastAPI

app = FastAPI()


@app.get("/")
def root():
    """curl からのリクエストに応答するエンドポイント"""
    return {"message": "Hello from Fargate222!"}


@app.get("/health")
def health():
    """ECS ヘルスチェック用エンドポイント"""
    return {"status": "ok"}
