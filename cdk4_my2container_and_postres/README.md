# CDK4: 2つのコンテナと Aurora Serverless (PostgreSQL)

cdk3 をベースに、以下の構成を実装したプロジェクトです。

## アーキテクチャ

```
┌─────────────────────────────────────────────────────────────┐
│                           VPC (2 AZ)                         │
├─────────────────────────────────────────────────────────────┤
│                                                               │
│  ┌────────────────────────┐    ┌────────────────────────┐  │
│  │   Public Subnet (AZ1)  │    │   Private Subnet (AZ2) │  │
│  │                        │    │                        │  │
│  │  ┌──────────────────┐  │    │  ┌────────────────────┐│  │
│  │  │  コンテナ1       │  │    │  │  コンテナ2        ││  │
│  │  │  Port: 8000      │  │    │  │  Port: 8000       ││  │
│  │  │  (Public IP)     │  │    │  │  (Private)        ││  │
│  │  └────────┬─────────┘  │    │  └────────┬──────────┘│  │
│  │           │            │    │           │           │  │
│  └───────────┼────────────┘    │           │           │  │
│              │                 │           │           │  │
│  curl        │ CloudMap        │           │           │  │
│  localhost   │ container2.local│           │           │  │
│    :8000     │                 │           │           │  │
│    /forward  └─────────────────┼───────────┼───────────┼──┤
│      /data                      │      PostgreSQL       │  │
│              GETリクエスト      │      (5432)           │  │
│              転送               │                        │  │
│                                 │  ┌──────────────────┐ │  │
│                                 │  │ Aurora Serverless│ │  │
│                                 │  │ PostgreSQL       │ │  │
│                                 │  │ (最安設定)        │ │  │
│                                 │  │ライター1台のみ   │ │  │
│                                 │  └──────────────────┘ │  │
│                                 │                        │  │
│                                 └────────────────────────┘  │
│                                                               │
└─────────────────────────────────────────────────────────────┘
```

## 構成内容

### 1. ネットワーク
- **VPC**: 2つのAvailabilityZone（NAT Gateway なし - 最安設定）
- **Public Subnet (AZ1)**: コンテナ1（パブリックIP）
- **Private Subnet (AZ2)**: コンテナ2とAurora Serverless

### 2. ECS Fargate
- **コンテナ1** (Public Subnet)
  - `curl localhost:8000/` で自身の情報を返す
  - `curl localhost:8000/forward/data` でコンテナ2の `/data` エンドポイントに転送
  - CloudMapで `container2.local` を名前解決

- **コンテナ2** (Private Subnet)
  - `GET /` で簡単なメッセージを返す
  - `GET /data` でPostgreSQLから取得したデータをJSON形式で返す
  - 環境変数で PostgreSQL 接続情報を受け取る

### 3. Aurora Serverless v2 (PostgreSQL)
- **バージョン**: PostgreSQL 16.13（ap-northeast-1で利用可能な16系最新）
- **配置**: Private Subnet (コンテナ2と同じAZ)
- **最安設定**:
  - インスタンスクラス: `db.serverless`
  - 最小ACU: 0（使用しない時は完全停止）
  - 最大ACU: 1
  - ライター: 1台のみ
  - リーダー: なし
- **自動初期化**: テーブルがない場合は自動作成 & サンプルデータ挿入

## 使用方法

### 1. デプロイ

```bash
cd cdk4_my2container_and_postres

# 初回のみ Bootstrap（AWS CDK環境準備）
cdk bootstrap

# スタックのシンセシス確認（オプション）
cdk synth

# デプロイ
cdk deploy
```

### 2. デプロイ後の確認

#### コンテナ1のパブリックIPを確認
AWS Console から ECS → Clusters → Cluster → Tasks → Container1Task を選択し、パブリックIPを確認します。

```bash
# コンテナ1に直接アクセス
CONTAINER1_IP=xxx.xxx.xxx.xxx
curl http://$CONTAINER1_IP:8000/

# コンテナ2を経由してDBデータを取得
curl http://$CONTAINER1_IP:8000/forward/data
```

#### レスポンス例

**`curl http://$CONTAINER1_IP:8000/`**
```json
{
  "message": "hello from container-1",
  "path": "/"
}
```

**`curl http://$CONTAINER1_IP:8000/forward/data`**
```json
{
  "status": "success",
  "message": "DB data from container-2",
  "data": [
    {
      "id": 1,
      "name": "データ1",
      "created_at": "2024-12-02T12:34:56.789012"
    },
    {
      "id": 2,
      "name": "データ2",
      "created_at": "2024-12-02T12:34:56.789012"
    },
    {
      "id": 3,
      "name": "データ3",
      "created_at": "2024-12-02T12:34:56.789012"
    }
  ]
}
```

### 3. ローカルテスト（docker-compose）

```bash
docker-compose up -d
curl http://localhost:8000/
curl http://localhost:8000/forward/data
docker-compose down
```

> 注: ローカルでは実際のAurora接続はできません。コンテナ2の環境変数を修正してローカルPostgreSQLを使う場合は、docker-compose.yml を編集してください。

### 4. スタック削除

```bash
cdk destroy
```

## セキュリティグループルール

| セキュリティグループ | 方向 | プロトコル | ポート | 送信元/送信先 |
|-------------------|------|----------|--------|-------------|
| sgContainer1 | Inbound | TCP | 8000 | 0.0.0.0/0 (任意) |
| sgContainer1 | Outbound | All | All | 0.0.0.0/0 |
| sgContainer2 | Inbound | TCP | 8000 | sgContainer1 |
| sgContainer2 | Outbound | All | All | 0.0.0.0/0 |
| sgAurora | Inbound | TCP | 5432 | sgContainer2 |

## コスト概算（AWS）

> 最安設定での概算です（リージョンにより異なります）

- **Aurora Serverless v2**: 約 $0.06/時間（使用時）× 24 × 30 ≈ $43/月
  - 最小ACU 0 なので使用しない時間は課金なし
- **Fargate (256 CPU, 512 MiB × 2 タスク)**: 約 $0.04/時間 × 24 × 30 × 2 ≈ $58/月
- **その他** (VPC, CloudMap等): 約 $5/月

**合計**: 約 $106/月 (未使用時間による変動あり、NAT Gateway削除で $32削減)

## トラブルシューティング

### コンテナ2がDBに接続できない場合

1. セキュリティグループの確認
   - sgContainer2 がsgAura のインバウンドルール（5432ポート）に許可されているか確認

2. ログの確認
   ```bash
   # ECS Console で Container2 Task のログを確認
   # または CloudWatch Logs で確認
   ```

3. DBの認証情報確認
   - AWS Secrets Manager で DB認証情報を確認
   - コンテナ2の環境変数が正しく設定されているか確認

### コンテナ1からコンテナ2への通信が失敗する場合

1. CloudMapの名前解決確認
   - コンテナ1で `nslookup container2.local` で確認

2. セキュリティグループの確認
   - sgContainer1 → sgContainer2 への 8000 ポート通信許可確認

## 参考

- [AWS CDK Documentation](https://docs.aws.amazon.com/cdk/)
- [Aurora Serverless v2](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless.html)
- [ECS Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/launch_types.html)
