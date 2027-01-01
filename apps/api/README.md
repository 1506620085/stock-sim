# Stock Sim API

股票复盘训练系统的 FastAPI 后端服务。

## 功能概览

- 行情与自选：标的搜索、日 K 同步、自选列表
- 复盘训练：复盘会话、买卖成交、盈亏统计
- 交易笔记：实盘笔记、操作规则 / 总结笔记（树形知识库）
- 系统设置：偏好与模板配置
- 对象存储：统一 `StorageService`，支持 MinIO / 腾讯云 COS / 阿里云 OSS / 七牛云 Kodo

## 本地环境搭建

使用 Python 3.12。以下命令在 apps/api 目录的 Windows 命令提示符执行。已有配置时保留 .env。生产访问控制与恢复演练见仓库的 docs/Docker部署.md。

```bash
py -3.12 -m venv ..\..\.venv312
..\..\.venv312\Scripts\activate
python -m pip install -r requirements-test.txt
if not exist .env copy .env.example .env
```

本地开发需要先启动 PostgreSQL，并确认 `DATABASE_URL` 指向目标库。仓库默认 Compose 使用外部数据库。

在 `apps/api` 目录执行数据库迁移：

```bash
..\..\.venv312\Scripts\activate
python -m alembic upgrade head
```

若未激活虚拟环境，也可直接运行：

```bash
..\..\.venv312\Scripts\python.exe -m alembic upgrade head
```

历史 SQL 脚本仅初始化到版本 0003。只在空库使用，随后继续运行迁移。

```bash
psql "postgresql://stock_sim:stock_sim@localhost:5432/stock_sim" -f sql/001_init_schema.sql
python -m alembic upgrade head
```

启动 API：

```bash
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

健康检查：

```text
http://127.0.0.1:8000/api/health
http://127.0.0.1:8000/api/health/db
```

通过前端开发服务器访问时，也可使用：

```text
http://127.0.0.1:5173/api/health
```

## 环境变量说明

复制 `.env.example` 为 `.env` 后按需修改。主要配置如下。

### 基础配置

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `APP_ENV` | 运行环境（`development` / `production`） | `development` |
| `DATABASE_URL` | PostgreSQL 连接串（SQLAlchemy + psycopg） | 见下方示例 |
| `MARKET_DATA_PROVIDER` | 行情数据源 | `akshare` |
| `TUSHARE_TOKEN` | Tushare Token（预留） | 空 |
| `TIMEZONE` | 时区 | `Asia/Shanghai` |
| `CORS_ORIGINS` | 允许跨域的前端源，逗号分隔 | 本地 Vite 地址 |
| `TRUST_PROXY_HEADERS` | 是否信任 Nginx 等反向代理头 | `false` |

示例：

```env
APP_ENV=development
DATABASE_URL=postgresql+psycopg://stock_sim:stock_sim@localhost:5432/stock_sim
MARKET_DATA_PROVIDER=akshare
TUSHARE_TOKEN=
TIMEZONE=Asia/Shanghai
CORS_ORIGINS=http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4173,http://localhost:4173
TRUST_PROXY_HEADERS=false
```

说明：

- `CORS_ORIGINS`：浏览器**直连** API 时需要配置；前端经 Vite / Nginx 同域代理 `/api` 时通常不触发跨域。
- 部署到 Nginx 后建议设置 `TRUST_PROXY_HEADERS=true`，以便正确识别客户端 IP 与协议。

### 对象存储配置（Storage）

业务层统一调用 `StorageService`，由 `STORAGE_TYPE` 决定具体云厂商实现，**无需改业务代码**即可切换。

```env
########################################
# Storage Configuration
# 可选值：
# minio    = MinIO（本地开发默认）
# tencent  = 腾讯云 COS
# aliyun   = 阿里云 OSS
# qiniu    = 七牛云 Kodo
########################################

STORAGE_TYPE=minio
```

| `STORAGE_TYPE` | 提供商 | 适用场景 |
|----------------|--------|----------|
| `minio` | MinIO | 本地开发默认 |
| `tencent` | 腾讯云 COS | 生产 / 腾讯云环境 |
| `aliyun` | 阿里云 OSS | 生产 / 阿里云环境 |
| `qiniu` | 七牛云 Kodo | 生产 / CDN 场景 |

只填写当前 `STORAGE_TYPE` 对应厂商的配置即可；其余可留空。

#### MinIO（本地默认）

```env
MINIO_ENDPOINT=http://127.0.0.1:9000
MINIO_ACCESS_KEY=minioadmin
MINIO_SECRET_KEY=minioadmin
MINIO_BUCKET=stock-review
MINIO_REGION=
MINIO_USE_SSL=false
```

| 变量 | 说明 |
|------|------|
| `MINIO_ENDPOINT` | MinIO API 地址（含协议） |
| `MINIO_ACCESS_KEY` | Access Key |
| `MINIO_SECRET_KEY` | Secret Key |
| `MINIO_BUCKET` | 桶名称；不存在时会自动创建 |
| `MINIO_REGION` | 区域（可留空） |
| `MINIO_USE_SSL` | 是否强制 HTTPS（`true` / `false`） |

#### 腾讯云 COS

```env
TENCENT_SECRET_ID=
TENCENT_SECRET_KEY=
TENCENT_REGION=ap-guangzhou
TENCENT_BUCKET=
```

| 变量 | 说明 |
|------|------|
| `TENCENT_SECRET_ID` | 腾讯云 SecretId |
| `TENCENT_SECRET_KEY` | 腾讯云 SecretKey |
| `TENCENT_REGION` | 地域，如 `ap-guangzhou` |
| `TENCENT_BUCKET` | 桶名称（形如 `bucket-appid`） |

#### 阿里云 OSS

```env
ALIYUN_ENDPOINT=oss-cn-guangzhou.aliyuncs.com
ALIYUN_ACCESS_KEY_ID=
ALIYUN_ACCESS_KEY_SECRET=
ALIYUN_BUCKET=
```

| 变量 | 说明 |
|------|------|
| `ALIYUN_ENDPOINT` | Endpoint（可不带 `https://`） |
| `ALIYUN_ACCESS_KEY_ID` | AccessKey ID |
| `ALIYUN_ACCESS_KEY_SECRET` | AccessKey Secret |
| `ALIYUN_BUCKET` | Bucket 名称 |

#### 七牛云 Kodo

```env
QINIU_ACCESS_KEY=
QINIU_SECRET_KEY=
QINIU_BUCKET=
QINIU_REGION=z2
QINIU_DOMAIN=https://your-domain.com
```

| 变量 | 说明 |
|------|------|
| `QINIU_ACCESS_KEY` | AccessKey |
| `QINIU_SECRET_KEY` | SecretKey |
| `QINIU_BUCKET` | 空间名称 |
| `QINIU_REGION` | 机房：`z0` 华东 / `z1` 华北 / `z2` 华南 / `na0` 北美 / `as0` 东南亚 |
| `QINIU_DOMAIN` | 外链域名（含协议），用于拼接访问地址 |

## 对象存储使用说明

代码位置：`app/services/storage/`

| 文件 | 作用 |
|------|------|
| `base.py` | `StorageProvider` 抽象接口（策略模式） |
| `factory.py` | 根据 `STORAGE_TYPE` 创建对应实现 |
| `service.py` | 业务统一入口 `StorageService` |
| `minio_provider.py` 等 | 各云厂商实现 |

### HTTP 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/storage/upload?folder=&filename=` | 上传 10 MiB 以内的 PNG、JPEG、GIF、WebP、BMP 位图，目录为 notes 或 notes/笔记编号 |
| `GET` | `/api/storage/files/{key}` | 读取已上传文件（编辑器内嵌图片使用此稳定地址） |

上传成功示例响应：

```json
{
  "key": "notes/1/20260716/abcd1234_cover.png",
  "url": "/api/storage/files/notes/1/20260716/abcd1234_cover.png",
  "bucket": "stock-review",
  "content_type": "image/png",
  "size": 12345
}
```

业务代码示例（不要直接依赖某一家 SDK）：

```python
from app.services.storage import get_storage_service

storage = get_storage_service()

# 上传
obj = storage.upload(
    key="notes/1/cover.png",
    data=file_bytes,
    content_type="image/png",
)

# 获取访问地址（支持预签名过期时间）
url = storage.get_url("notes/1/cover.png", expires_in=3600)

# 判断是否存在
ok = storage.exists("notes/1/cover.png")

# 删除
storage.delete("notes/1/cover.png")
```

切换云厂商步骤：

1. 修改 `.env` 中的 `STORAGE_TYPE`
2. 填写对应厂商密钥与桶配置
3. 重启 API 进程

无需改 router / service 业务代码。后续扩展华为云 OBS、AWS S3 时，新增 Provider 并在 `factory.py` 注册即可。

## 项目结构（简要）

```text
apps/api/
├── app/
│   ├── main.py              # FastAPI 入口
│   ├── core/                # 配置、数据库
│   ├── models/              # SQLModel 表模型
│   ├── schemas/             # 请求/响应模型
│   ├── routers/             # HTTP 路由
│   ├── services/            # 业务与外部能力（行情、存储等）
│   └── migrations/          # Alembic 迁移
├── sql/                     # 可选 SQL 初始化脚本
├── .env.example             # 环境变量模板
├── requirements.txt
└── README.md
```

## 依赖安装提示

对象存储相关依赖已写入 `requirements.txt`：

- `minio`
- `cos-python-sdk-v5`
- `oss2`
- `qiniu`

执行 `python -m pip install -r requirements-test.txt` 即可一并安装。

## 升级模拟账户到 0008

1. 备份数据库，保留原浏览器站点数据，暂停旧版前端写入。前后端需一起更新。
2. 本地部署在 `apps/api` 中运行 `python -m alembic upgrade head`。两种 Docker 部署在新版 API 启动时都会自动运行迁移。降级到 0007 会删除模拟账户和结算流水表，降级前请另行备份。
3. 在原浏览器、原站点地址打开「系统设置 → 模拟账户」。首次清除、删除会话或重置账户之前，如显示「导入旧账户」，核对四项金额后执行一次。多个浏览器的金额可能不同，应选记录最完整的一份。导入只写入账户金额，不重复导入数据库已有交易。旧浏览器数据已丢失时，已清除交易的历史结算差额无法由迁移推算。
4. 检查设置与统计的总盈亏是否一致。复盘按会话计算仓位与可用资金，账户汇总各会话已实现盈亏和结算调整，收益率按现有资产计算。保留记录重置会调整资金基数，并保留累计盈亏。清空重置会清零账户调整，历史结算凭据仍保留用于防止重复入账。

结算时由客户端传入唯一 `operation_id`，同一次请求重试必须复用原编号和请求内容。删除带交易的会话使用 `clear-trades` 并传入 `delete_session=true`，结算和删除在同一事务完成。复盘日早于末笔交易时，应先推进至末笔交易日或之后。

新建区间复盘按期初 FIFO 账面成本和期末持仓估值计算，自动终点取最后可见交易日，快照版本为 2。已有复盘快照原样保留，历史未平仓区间的旧盈亏需要重新核对。

### 历史交易检查

下面的只读查询可找出历史超卖或数量无效的交易。请先核对原始记录，修正后再导入。升级不会自动删除或修改成交记录。

```sql
WITH positions AS (
    SELECT session_id, trade_date, id, quantity,
           SUM(CASE WHEN side = 'buy' THEN quantity ELSE -quantity END)
           OVER (PARTITION BY session_id ORDER BY trade_date, id) AS balance
    FROM trades
)
SELECT * FROM positions
WHERE balance < 0 OR quantity <= 0
ORDER BY session_id, trade_date, id;
```

### 回归测试

后端在 `apps/api` 中运行 `python -m unittest discover -s tests -v`，测试使用 SQLite 内存库。前端在 `apps/web` 中运行 `node --test tests/replay.test.mjs`。PostgreSQL 行锁还需在独立测试库验证，可让两个请求同时卖出同一会话仅剩的 100 股，预期只成交一次。
