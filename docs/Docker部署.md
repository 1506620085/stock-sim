# Docker 部署指南

本文说明如何在 **Windows / Linux 服务器** 上用 Docker 部署股票 K 线复盘训练系统。

根据环境选择模式：

| 模式 | 形态 | 适用场景 | 启动命令 |
| --- | --- | --- | --- |
| **A. 一体机（推荐干净机器）** | **单个容器**内含 Nginx 前端 + FastAPI + PostgreSQL + MinIO | 无已有库/对象存储，希望一条命令拉起 | `docker compose -f docker-compose.allinone.yml up -d --build` |
| **B. 复用已有中间件** | `api` + `web` 两个容器，连接已有 `postgres` / `minio` | 服务器上已有数据库与 MinIO | `docker compose -f docker-compose.external.yml up -d --build`（需先配网络或宿主机地址） |

相关文件：

| 文件 | 作用 |
| --- | --- |
| `docker-compose.allinone.yml` | **模式 A**：单容器编排 |
| `docker/allinone/` | 一体机 Dockerfile、Nginx、supervisord、启动脚本 |
| `docker-compose.external.yml` | **模式 B**：仅 api + web，依赖外部 `stock-sim-shared` 网络 |
| `docker-compose.yml` | 模式 B 快捷入口（`include` 上述 external 编排） |
| `docker/external/` | 模式 B Dockerfile、Nginx、entrypoint、网络/预拉镜像脚本 |
| `.env.example.A` | **模式 A** 环境变量模板 → 复制为 `.env` |
| `.env.example.B` | **模式 B** 环境变量模板 → 复制为 `.env` |

---

## 0. 前置条件

1. 安装 Docker Engine + Compose（或 Docker Desktop）。
2. 确认：`docker version`、`docker compose version`。
3. 建议内存 ≥ 4GB（一体机构建前端 + 安装依赖更吃资源）。
4. 命令均在**仓库根目录**执行。

### 网络与访问控制

两种编排只将 Web 发布到宿主机 127.0.0.1:8080。远程访问请在同一宿主机配置 HTTPS 反向代理，保留原 Host、Origin 和 Authorization，向外仅开放 HTTPS。生产模式通过 HTTP Basic 验证单个操作员，用户名为 admin，密码由 STOCK_SIM_PASSWORD 指定。认证后可访问全部模拟账户。浏览器可能缓存登录状态，共用设备请使用独立浏览器会话并在用完后关闭。

## 1. 首次配置

1. 首次安装从 .env.example.A 或 .env.example.B 复制到仓库根目录的 .env。已有配置请逐项补齐，避免覆盖。
2. 为 STOCK_SIM_PASSWORD、POSTGRES_PASSWORD、MINIO_SECRET_KEY 分别生成独立随机值。可逐次运行 python -c "import secrets; print(secrets.token_urlsafe(32))"。设置独立的 MINIO_ACCESS_KEY。数据库用户、库名和密码需要适合 URL。模式 B 应预先配置专用数据库和对象存储用户。已有卷更换密码须同步更新实际服务。
3. 将 CORS_ORIGINS 设为浏览器访问的完整 HTTPS 来源，多个来源用英文逗号隔开，地址末尾不加斜线。本机测试可使用 http://127.0.0.1:8080。保留 VITE_API_BASE_URL 为空，浏览器同源访问 /api。MinIO 经应用代理访问。
4. 限制 .env 和备份目录的文件权限。使用 docker compose -f docker-compose.external.yml config --quiet 校验配置，模式 A 替换为 docker-compose.allinone.yml。启动前先备份，容器会自动应用迁移。

## 2. 备份和恢复

在安装了 PostgreSQL 客户端的维护主机上，使用与业务库版本匹配的 pg_dump 和 pg_restore。在 apps/api 下使用 Python 3.12 环境并配置要备份的数据库，BACKUP_DIR 指向受限持久化目录。

- python -m app.maintenance backup --database-only 创建数据库归档。移除 --database-only 可同时备份 MinIO 桶。
- python -m app.maintenance verify --key 备份编号 校验归档。仅恢复可信来源的备份。
- python -m app.maintenance drill 对源库创建一致性快照，备份并还原到新库，逐表比较行数和摘要。执行账号需要建库权限。演练会留下隔离库，按数据保留策略管理。
- python -m app.maintenance restore --key 备份编号 --target 新库名称 恢复到新库。包含对象的归档另需 --bucket 新桶名。确认恢复结果后再决定是否切换。
- python -m app.maintenance schedule --database-only --at 18:30 --retain-days 30 为现有每日维护任务，除备份外还会执行行情及账户维护。只需备份时请定时调用 backup 子命令。保留异机加密副本并定期进行恢复演练。


## 3. 模式 A：一体机（单容器）

一个容器内同时运行：

```text
Nginx(:80)  → 静态前端 + 反代 /api
FastAPI     → 127.0.0.1:8000
PostgreSQL  → 127.0.0.1:5432（仅容器内）
MinIO       → 127.0.0.1:9000 / 控制台 127.0.0.1:9001
```

由 `supervisord` 托管进程；数据落在 Docker volume，容器重建不丢库。

### 凭据

初始化前完成第 1 节配置。仅容器内部可访问 MinIO 控制台。

### 3.1 启动

```bash
# 首次启动前先完成第 1 节配置

docker compose -f docker-compose.allinone.yml up -d --build
```

首次构建可能较慢（前端 npm + pip；还会用到已本地存在或临时拉取的基础镜像）。

#### 可选：先手动下载基础镜像再 compose（推荐网络不稳时）

一体机构建依赖这些基础镜像（须与 `Dockerfile` 一致）：

| 镜像 | 用途 |
| --- | --- |
| `golang:1.24-bookworm` | 从源码编译 MinIO（Hub/Quay 的 minio 镜像已不可用） |
| `node:22-bookworm-slim` | 构建前端 |
| `python:3.12-slim-bookworm` | 运行后端 / 安装系统包 |

**方式 1：在部署机上直接 pull（能访问 Docker Hub 时）**

```bash
docker pull golang:1.24-bookworm
docker pull node:22-bookworm-slim
docker pull python:3.12-slim-bookworm

docker compose -f docker-compose.allinone.yml up -d --build
```

本地已有同名镜像时，`docker compose build` **不会再从网上拉**（除非标签不存在或你强制 `--pull`）。

> **说明**：自约 2026-09 起，Docker Hub 上的 `minio/minio` 已删除；`quay.io/minio/minio` 也可能 `unauthorized`。一体机改为构建时用 **Go 编译 MinIO**，构建阶段仍需能访问 `proxy.golang.org` / GitHub（可配 `GOPROXY`，如国内用 `https://goproxy.cn,direct`）。

**方式 2：在能上网的机器导出，拷到部署机导入**

```bash
# 能访问 Hub 的机器
chmod +x docker/allinone/preload-images.sh docker/allinone/load-images.sh
./docker/allinone/preload-images.sh
# 把 docker/allinone/images/*.tar 拷到部署机同路径

# 部署机
./docker/allinone/load-images.sh
docker compose -f docker-compose.allinone.yml up -d --build
```

手动导入示例：

```bash
docker load -i docker/allinone/images/golang__1.24-bookworm.tar
docker load -i docker/allinone/images/node__22-bookworm-slim.tar
docker load -i docker/allinone/images/python__3.12-slim-bookworm.tar
```

查看状态：

```bash
docker compose -f docker-compose.allinone.yml ps
docker compose -f docker-compose.allinone.yml logs -f app
```

健康检查通过后访问：

| 检查 | 地址 |
| --- | --- |
| 前端 | http://127.0.0.1:8080 |
| API | http://127.0.0.1:8080/api/health |
| 数据库 | http://127.0.0.1:8080/api/health/db |


容器名：`stock-sim`。

### 3.2 一体机内部连接说明

容器内固定：

- `DATABASE_URL=...@127.0.0.1:5432/...`
- `MINIO_ENDPOINT=http://127.0.0.1:9000`

**不要**再配置 `stock-sim-shared`，也**不需要**已有 postgres/minio。

浏览器通过同源 /api/storage 读取笔记图片。

### 3.3 数据卷

| Volume | 内容 |
| --- | --- |
| `stock_sim_allinone_pgdata` | PostgreSQL |
| `stock_sim_allinone_minio` | MinIO 对象 |

备份示例：

```bash
docker exec -T stock-sim gosu postgres pg_dump -U stock_sim stock_sim > backup.sql
```

### 3.4 更新一体机

```bash
git pull
docker compose -f docker-compose.allinone.yml build --no-cache app
docker compose -f docker-compose.allinone.yml up -d --force-recreate app
```

---

## 4. 模式 B：复用已有 postgres / minio

使用 `docker-compose.external.yml`（或根目录 `docker-compose.yml` include），只启动 `stock-sim-api` + `stock-sim-web`。相关文件在 `docker/external/`。

### 4.1 前置

```bash
docker ps   # 确认已有 postgres、minio
docker exec -it postgres psql -U postgres -c "CREATE DATABASE stock_sim OWNER stock_sim;"
```

将数据库、存储和应用密钥按第 1 节配置。确认外部服务已加入共享网络。

可选：弱网环境先预拉基础镜像：

```bash
chmod +x docker/external/*.sh
./docker/external/preload-images.sh   # 有网机器
# 拷贝 docker/external/images/*.tar 到部署机后：
./docker/external/load-images.sh
```

### 4.2 连通方式（二选一）

**共享网络（推荐）：**

```bash
chmod +x docker/external/*.sh
./docker/external/setup-network.sh
# 自定义容器名：
# POSTGRES_CONTAINER=my-pg MINIO_CONTAINER=my-minio ./docker/external/setup-network.sh
```

compose 会把 **api** 自动加入 `shared`；脚本负责把外部 postgres/minio 接进 `stock-sim-shared`。  
若未创建网络，会报：`network stock-sim-shared not found`。

**或宿主机端口（Linux 常用）：** 改 `docker-compose.external.yml` 中：

```yaml
DATABASE_URL: postgresql+psycopg://${POSTGRES_USER}:${POSTGRES_PASSWORD}@172.17.0.1:${POSTGRES_PORT:-5432}/${POSTGRES_DB}
MINIO_ENDPOINT: http://172.17.0.1:${MINIO_API_PORT:-9000}
```

（Windows Docker Desktop 可用 `host.docker.internal`。）走宿主机时可不创建 `stock-sim-shared`，但需去掉或改写 compose 里对 `shared` 外部网络的依赖。

### 4.3 启动

```bash
docker compose -f docker-compose.external.yml up -d --build
# 或：docker compose up -d --build
```

验证：`http://127.0.0.1:8080/api/health/db`。

---

## 5. 环境变量要点

| 变量 | 作用 |
| --- | --- |
| STOCK_SIM_PASSWORD | 应用登录密码 |
| CORS_ORIGINS | 同源站点白名单 |
| POSTGRES_USER / POSTGRES_PASSWORD | 数据库用户和独立密码 |
| MINIO_ACCESS_KEY / MINIO_SECRET_KEY | 存储凭据 |
| `MINIO_BUCKET` | 桶名，默认 `stock-review` |
| `VITE_API_BASE_URL` | 留空，走同域 `/api` |

### 哪些数据跨设备共享

| 数据 | 存储 | 跨电脑 |
| --- | --- | --- |
| 复盘 / 笔记 / 行情等 | PostgreSQL | ✅ |
| 笔记图片 | MinIO | ✅（公网/局域网地址配对） |
| 做 T、均摊历史等 | 浏览器 `localStorage` | ❌ |

---

## 6. 架构示意

### 模式 A（单容器）

```text
浏览器 → :8080 → [stock-sim 容器]
                    Nginx → 静态页
                         → 127.0.0.1:8000 FastAPI
                    PostgreSQL / MinIO（同容器，volume 持久化）
浏览器 → Nginx → /api/storage → MinIO
```

### 模式 B

```text
浏览器 → web:8080 → Nginx → api:8000
api → postgres / minio（外部容器或宿主机端口）
```

---

## 7. 日常命令

### 模式 A

```bash
docker compose -f docker-compose.allinone.yml ps
docker compose -f docker-compose.allinone.yml logs -f app
docker compose -f docker-compose.allinone.yml stop
docker compose -f docker-compose.allinone.yml up -d
docker compose -f docker-compose.allinone.yml build --no-cache app
docker compose -f docker-compose.allinone.yml up -d --force-recreate app
docker exec -it stock-sim bash
```

### 模式 B

```bash
docker compose -f docker-compose.external.yml ps
docker compose -f docker-compose.external.yml logs -f api
docker compose -f docker-compose.external.yml build --no-cache web api
docker compose -f docker-compose.external.yml up -d --force-recreate web api
# 上述也可用简写：docker compose ...（根目录 include）
```

---

## 8. 常见问题

### 8.1 `network stock-sim-shared not found`

你在跑 **模式 B**。先：

```bash
./docker/external/setup-network.sh
```

或改用模式 A：`docker compose -f docker-compose.allinone.yml up -d --build`。

### 8.2 模式 B：`Temporary failure in name resolution` / `Name or service not known`

api 解析不到 `postgres`。按 [4.2](#42-连通方式二选一) 做网络 connect 或改宿主机地址。

### 8.3 一体机构建失败（rollup / npm 超时）

一体机 Dockerfile 已使用 bookworm + 显式安装 `@rollup/rollup-linux-x64-gnu`，前端 `npm ci` 默认走 **npmmirror**，并带超时加大与最多 5 次重试。

若仍出现 `Exit handler never called!` / `npm ci` 失败：多为弱网或内存不足，**不是**「下到一半会自动续传」——该层失败后重跑会重新 `npm ci`，换镜像源后通常一次就能过：

```bash
# 用已改好的 Dockerfile 重新构建（保留其它层缓存）
docker compose -f docker-compose.allinone.yml build app
docker compose -f docker-compose.allinone.yml up -d

# 仍慢时可显式指定源：
# docker compose -f docker-compose.allinone.yml build \
#   --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
#   --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple \
#   app

# 彻底干净重建（更慢）：
# docker builder prune -f
# docker compose -f docker-compose.allinone.yml build --no-cache app
```

### 8.4 拉取基础镜像 / MinIO 镜像失败

一体机构建需要本地已有或能拉取：`golang:1.24-bookworm`、`node:22-bookworm-slim`、`python:3.12-slim-bookworm`。**不要**再 pull `minio/minio` 或 `quay.io/minio/minio`（已不可用）；MinIO 在构建时由 Go 编译。

可先按 [3.1 可选：手动下载基础镜像](#31-启动)（模式 A）或 [4.1](#41-前置)（模式 B：`docker/external/preload-images.sh`）用 `docker pull` / 预导 tar 准备好，再 `up -d --build`。也可配置 Docker registry mirror。模式 A 若 Go 模块下载慢，可在 Dockerfile 的 `minio-build` 阶段把 `GOPROXY` 改为 `https://goproxy.cn,direct`。

### 8.4.1 `Temporary failure resolving ...` / apt 找不到包

这是 **Docker 构建容器 DNS 坏了**（换阿里云/清华源也一样会 `Temporary failure resolving`），不是单纯换源能解决。

检查构建网络的 DNS 和镜像源连通性。

```bash
docker compose -f docker-compose.allinone.yml build app
```

若隔离构建网络无法访问软件源，先检查 DNS。仅在受信任的专用构建机上可临时采用以下方式。

```bash
DOCKER_BUILDKIT=1 docker build --network=host \
  -f docker/allinone/Dockerfile -t stock-sim-app .
# 再在 compose 里把 image 指过去，或更新 compose 后 rebuild
```

仍失败则给 Docker 配 DNS 并重启：

```bash
# 写入 /etc/docker/daemon.json（若已有其它字段请合并，不要整文件覆盖丢配置）
cat >/etc/docker/daemon.json <<'EOF'
{
  "dns": ["223.5.5.5", "119.29.29.29", "8.8.8.8"]
}
EOF
systemctl restart docker

# 自检：容器内应能解析域名
docker run --rm python:3.12-slim-bookworm getent hosts mirrors.aliyun.com
```

### 8.5 迁移版本冲突

```bash
# 模式 A
docker exec -it stock-sim bash -c 'cd /app && alembic current'

# 模式 B
docker compose exec api alembic current
```

无重要数据时可删库重建后重启容器。

### 8.6 局域网无法安全连接

检查外层 HTTPS 反向代理证书、Host、Origin 和 CORS_ORIGINS 是否一致。

### 8.7 git pull 后页面仍旧

必须 `build --no-cache` + `--force-recreate`，并 Ctrl+F5。

### 8.8 做 T 记录其他电脑看不到

`localStorage`，不在数据库中，属预期行为。

---

## 9. 部署清单

### 模式 A（一体机）

1. [ ] 安装 Docker  
2. [ ] 填写模式 A 环境变量并备份
3. [ ] 校验配置并构建镜像
4. [ ] 核对登录、健康检查和 HTTPS 入口

### 模式 B

1. [ ] 已有 `postgres`、`minio`  
2. [ ] 设置独立的应用密码并核对已有服务凭据
3. [ ] 创建库 + `./docker/external/setup-network.sh`（或宿主机连接）  
4. [ ] `docker compose -f docker-compose.external.yml up -d --build`  
5. [ ] 验证健康检查  

---

## 10. 模式对比与注意

| | 模式 A 一体机 | 模式 B 拆分 |
| --- | --- | --- |
| 容器数 | 1 | 2（+ 外部库） |
| 运维复杂度 | 低，适合内网试用 | 需处理网络/主机名 |
| 扩展性 | 差（库与应用耦合） | 更好 |
| 生产建议 | 可用但非最佳实践 | 更接近常见部署 |

一体机把数据库打进同一容器，便于「拷走就跑」；若以后要独立扩容或单独备份策略，可迁到模式 B 或标准多服务 compose。

---

## 修订记录

| 日期 | 说明 |
| --- | --- |
| 2026-08-13 | 初稿 |
| 2026-08-26 | 模式 B、排错合集 |
| 2026-09-02 | 对照实践修正文档 |
| 2026-09-29 | **模式 A 改为单容器一体机**（`docker-compose.allinone.yml` + `docker/allinone`）；原多服务全栈改为一体机；`docker-compose.yml` 专用于模式 B |
| 2026-09-30 | **模式 B 收敛到 `docker/external/`**（`docker-compose.external.yml` + Dockerfile/nginx/entrypoint/网络脚本）；根 `docker-compose.yml` 改为 include |
