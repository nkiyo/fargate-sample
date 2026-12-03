# コンテナ1: 受けたリクエストをコンテナ2へ転送し、応答をリクエスト元に返すHTTPサーバー
import json
import os
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

# コンテナ2のアドレス(ローカルは docker-compose のサービス名、AWS は CloudMap の名前)
CONTAINER2_URL = os.environ.get("CONTAINER2_URL", "http://container2:8000")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/forward"):
            try:
                # コンテナ2へ転送
                resp = urllib.request.urlopen(
                    f"{CONTAINER2_URL}{self.path}", timeout=5
                )
                body = resp.read()
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                self.send_header("X-Forwarded-By", "container-1")
            except Exception as e:
                body = json.dumps({"error": str(e)}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            # 自分自身で応答
            body = json.dumps({
                "message": "hello from container-1",
                "path": self.path,
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def log_message(self, fmt, *args):
        print(f"[container1] {self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    print(f"[container1] forwarding to {CONTAINER2_URL}", flush=True)
    HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
