# コンテナ2: PostgreSQLにアクセスし、DBの内容を返すHTTPサーバー
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

# PostgreSQL接続用の環境変数
DB_HOST = os.environ.get("DB_HOST", "localhost")
DB_PORT = os.environ.get("DB_PORT", "5432")
DB_NAME = os.environ.get("DB_NAME", "appdb")
DB_USER = os.environ.get("DB_USER", "postgres")
DB_PASSWORD = os.environ.get("DB_PASSWORD", "")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        """
        GETリクエストに応答
        /data エンドポイント: DBからデータを取得して返す
        その他: 簡単なメッセージを返す
        """
        if self.path == "/data":
            try:
                # PostgreSQLに接続してデータを取得
                import psycopg2
                
                connection = psycopg2.connect(
                    host=DB_HOST,
                    port=DB_PORT,
                    database=DB_NAME,
                    user=DB_USER,
                    password=DB_PASSWORD,
                )
                cursor = connection.cursor()
                
                # サンプルテーブルが存在するかチェック
                cursor.execute("""
                    SELECT EXISTS (
                        SELECT FROM information_schema.tables 
                        WHERE table_schema = 'public' AND table_name = 'sample_data'
                    );
                """)
                table_exists = cursor.fetchone()[0]
                
                if not table_exists:
                    # テーブルが存在しない場合は作成してサンプルデータを挿入
                    cursor.execute("""
                        CREATE TABLE sample_data (
                            id SERIAL PRIMARY KEY,
                            name VARCHAR(100),
                            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                        );
                    """)
                    cursor.execute("""
                        INSERT INTO sample_data (name) VALUES ('データ1'), ('データ2'), ('データ3');
                    """)
                    connection.commit()
                
                # データを取得
                cursor.execute("SELECT id, name, created_at FROM sample_data ORDER BY id;")
                rows = cursor.fetchall()
                
                data_list = [
                    {
                        "id": row[0],
                        "name": row[1],
                        "created_at": row[2].isoformat() if row[2] else None,
                    }
                    for row in rows
                ]
                
                cursor.close()
                connection.close()
                
                body = json.dumps({
                    "status": "success",
                    "message": "DB data from container-2",
                    "data": data_list,
                }).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                
            except Exception as e:
                body = json.dumps({
                    "status": "error",
                    "message": str(e),
                }).encode()
                self.send_response(500)
                self.send_header("Content-Type", "application/json")
                
        else:
            # /data以外のパスは簡単な応答
            body = json.dumps({
                "message": "hello from container-2",
                "path": self.path,
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
        
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print(f"[container2] {self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    print(f"[container2] DB connection: {DB_USER}@{DB_HOST}:{DB_PORT}/{DB_NAME}", flush=True)
    HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()

