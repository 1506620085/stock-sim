"""Local administration only. No backup or restore endpoints are exposed over HTTP."""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
import uuid

import psycopg
from psycopg import sql
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlmodel import Session

from app.core.config import get_settings
from app.core.database import engine
from app.services.storage.minio_provider import _parse_minio_endpoint

settings = get_settings()
url = make_url(settings.database_url)
root = Path(os.getenv("BACKUP_DIR", str(Path.home() / "stock-sim-backups"))).resolve()
pattern = r"stock-\d{8}T\d{6}-[a-f0-9]{8}"


def pg(command, database, *options):
    env = os.environ.copy()
    for key, value in (("PGHOST", url.host), ("PGPORT", url.port), ("PGUSER", url.username),
                       ("PGPASSWORD", url.password), ("PGDATABASE", database)):
        if value is not None:
            env[key] = str(value)
    for key in ("sslmode", "sslrootcert", "sslcert", "sslkey"):
        if key in url.query:
            env["PG" + key.upper()] = str(url.query[key])
    subprocess.run([command, "--no-password", *map(str, options)], env=env, check=True)


def storage():
    from minio import Minio
    host, secure = _parse_minio_endpoint(settings.minio_endpoint, settings.minio_use_ssl)
    return Minio(host, access_key=settings.minio_access_key, secret_key=settings.minio_secret_key,
                 secure=secure, region=settings.minio_region or None)


def checksum(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024*1024), b""):
            digest.update(block)
    return digest.hexdigest()


def inspect(path):
    if path.is_symlink() or path.resolve().parent != root:
        raise ValueError("备份路径无效")
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    names = ["db.dump"] + [str(i) for i in range(len(manifest["objects"]))]
    if set(names) != set(manifest["hashes"]):
        raise ValueError("清单不一致")
    for name in names:
        file = path / name
        if file.is_symlink() or checksum(file) != manifest["hashes"][name]:
            raise ValueError("文件已损坏 " + name)
    pg("pg_restore", url.database, "--file", os.devnull, path / "db.dump")
    return manifest


def backup(database_only=False):
    key = datetime.now(timezone.utc).strftime("stock-%Y%m%dT%H%M%S-") + uuid.uuid4().hex[:8]
    path = root / (key + ".partial")
    path.mkdir(parents=True, mode=0o700)
    pg("pg_dump", url.database, "--format=custom", "--file", path / "db.dump", "--dbname", url.database)
    manifest = dict(database=url.database, bucket=None, objects=[], hashes={})
    if not database_only:
        if settings.storage_type.lower() != "minio":
            raise ValueError("完整备份仅支持 MinIO，其他存储请单独备份并显式选用 --database-only")
        client = storage()
        bucket = settings.minio_bucket
        manifest["bucket"] = bucket
        for i, item in enumerate(client.list_objects(bucket, recursive=True)):
            result = client.fget_object(bucket, item.object_name, str(path / str(i)))
            if result.etag != item.etag or (path / str(i)).stat().st_size != item.size:
                raise ValueError("附件在备份过程中变化，请重试")
            manifest["objects"].append(dict(key=item.object_name, mime=result.content_type))
    manifest["hashes"] = {file.name: checksum(file) for file in path.iterdir()}
    (path / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    inspect(path)
    path.rename(root / key)
    print("备份完成", key, flush=True)
    return key


def listing():
    return sorted((p for p in root.glob("stock-*") if re.fullmatch(pattern,p.name)
                   and p.is_dir() and not p.is_symlink() and (p / "manifest.json").is_file()), reverse=True)


def expire(days):
    if days < 1:
        return
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    latest = set()
    for path in listing():
        info = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
        if info["database"] != url.database or info["bucket"] not in (None, settings.minio_bucket):
            continue
        kind = info["bucket"]
        if kind not in latest:
            inspect(path)
            latest.add(kind)
            continue
        if path.stat().st_mtime < cutoff.timestamp():
            inspect(path)
            names = {"manifest.json", *info["hashes"]}
            if {p.name for p in path.iterdir()} != names:
                continue
            for name in names:
                (path / name).unlink()
            path.rmdir()


def restore(path, target, bucket):
    manifest = inspect(path)
    if not re.fullmatch(r"[a-z][a-z0-9_]{2,55}",target or "") or target == url.database:
        raise ValueError("请指定新的小写数据库名称")
    if manifest["bucket"]:
        client = storage()
        if not bucket or bucket==settings.minio_bucket or client.bucket_exists(bucket):
            raise ValueError("请指定新的 MinIO 存储桶")
    with psycopg.connect(url.set(drivername="postgresql").render_as_string(hide_password=False),
                         autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0").format(sql.Identifier(target)))
    pg("pg_restore",target,"--exit-on-error","--single-transaction","--no-owner","--no-acl",
       "--dbname",target,path / "db.dump")
    if manifest["bucket"]:
        client.make_bucket(bucket)
        for i, obj in enumerate(manifest["objects"]):
            client.fput_object(bucket,obj["key"],str(path / str(i)),content_type=obj["mime"] or "application/octet-stream")
    print("已恢复到新目标，当前应用配置未更改", target, bucket or "")


def daily(adjust, repair):
    from app.routers.business import capture
    from app.routers.market_ops import sync, quality, refresh
    failures = []
    with Session(engine) as session:
        for kind in ("calendar","benchmark"):
            try:
                refresh(kind,session)
            except Exception:
                session.rollback()
                failures.append(kind)
        for key in session.scalars(text("SELECT DISTINCT instrument_id FROM watchlist_items")).all():
            try:
                sync(key,adjust,False,session)
                if repair and any(not r["halted"] for r in quality(key,adjust,session)["gaps"]):
                    sync(key,adjust,True,session)
            except Exception:
                session.rollback()
                failures.append("instrument-"+str(key))
        for aid,sid in session.execute(text("SELECT account_id,id FROM replay_sessions WHERE NOT archived")).all():
            with Session(engine) as worker:
                worker.info["account_id"] = aid
                try:
                    capture(sid,worker)
                except Exception:
                    failures.append("session-"+str(sid))
    if failures:
        raise RuntimeError("未完成 " + ", ".join(failures))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("task",choices=["backup","verify","list","restore","migrate","daily","schedule"])
    parser.add_argument("--key")
    parser.add_argument("--target")
    parser.add_argument("--bucket")
    parser.add_argument("--database-only",action="store_true")
    parser.add_argument("--repair",action="store_true")
    parser.add_argument("--adjust",choices=["qfq","hfq","none"],default="qfq")
    parser.add_argument("--retain-days",type=int,default=0)
    parser.add_argument("--at",default="18:30")
    args = parser.parse_args()
    if args.task=="list":
        for path in listing():
            item=json.loads((path/"manifest.json").read_text(encoding="utf-8"))
            print(path.name,item["database"],item["bucket"] or "仅数据库",len(item["objects"]))
    elif args.task in ("verify","restore"):
        if not re.fullmatch(pattern,args.key or ""):
            parser.error("请通过 --key 指定备份编号")
        if args.task=="verify":
            inspect(root / args.key)
            print("校验通过",args.key)
        else:
            restore(root / args.key,args.target,args.bucket)
    elif args.task=="daily":
        daily(args.adjust,args.repair)
    elif args.task=="schedule":
        import traceback
        moment=datetime.strptime(args.at,"%H:%M").time()
        while True:
            now=datetime.now()
            at=datetime.combine(now.date(),moment)
            if at<=now:
                at+=timedelta(days=1)
            time.sleep(max(0,at.timestamp()-time.time()))
            try:
                backup(args.database_only)
                expire(args.retain_days)
                daily(args.adjust,args.repair)
            except Exception:
                traceback.print_exc()
    else:
        backup(args.database_only)
        if args.task=="migrate":
            from alembic import command
            from alembic.config import Config
            command.upgrade(Config(str(Path(__file__).resolve().parents[1]/"alembic.ini")),"head")
        elif args.task=="backup":
            expire(args.retain_days)


if __name__=="__main__":
    main()
