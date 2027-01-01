"""Opt-in isolated benchmark. Run from apps/api with PYTHONPATH set to that directory."""
import os
import sys
import time
import statistics
from uuid import uuid4

import requests
from sqlalchemy import text
from app.core.database import engine

base = "http://127.0.0.1:18001/api/"
if not (__debug__ and os.getenv("STOCK_QA") == "isolated" and
        engine.url.database.startswith("stock_sim_qa_") and
        requests.get(base+"qa/isolated", timeout=5).json() == {"isolated": True}):
    raise RuntimeError("Requires isolated local QA environment")

client = requests.Session()


def call(path, **kwargs):
    resp = client.request("POST" if "json" in kwargs else "GET", base+path, timeout=30, **kwargs)
    resp.raise_for_status()
    return resp.json()


if len(sys.argv) == 1:
    source = call("replay-sessions")[0]
    aid = call("business/accounts", json={"name":"bench-"+uuid4().hex, "cash":1000000})
    client.headers["X-Account-Id"] = str(aid)
    sid = call("replay-sessions", json={**source,"name":"FIFO bench"})["id"]
    with engine.begin() as conn:
        conn.execute(text("""
          INSERT INTO trades(account_id,session_id,instrument_id,trade_date,side,quantity,price,price_rule,fee,created_at)
          SELECT account_id,id,instrument_id,current_date_value,
            CASE WHEN i%2=1 THEN 'buy' ELSE 'sell' END,100,10+i%2,'close',1,now()
          FROM (SELECT *,s.current_date AS current_date_value FROM replay_sessions s WHERE id=:sid AND account_id=:aid) r
          CROSS JOIN generate_series(1,2000) i ORDER BY i
        """),dict(sid=sid, aid=aid))
        conn.execute(text("ANALYZE trades"))
else:
    aid, sid = map(int, sys.argv[1:])
    client.headers["X-Account-Id"] = str(aid)
print("account/session", aid, sid, flush=True)
with engine.connect() as conn:
    for row in conn.execute(text("""EXPLAIN (ANALYZE, BUFFERS)
        SELECT * FROM trades WHERE account_id=:a ORDER BY trade_date,id LIMIT 50"""),dict(a=aid)):
        print(row[0])
for endpoint in ("stats/summary", "account", f"account/ledger/{sid}"):
    timings = []
    for _ in range(6):
        start = time.perf_counter()
        data = call(endpoint)
        timings.append(round((time.perf_counter()-start)*1000,1))
        assert data.get("realized",data.get("realized_pnl")) == -102000, endpoint
    print(endpoint, timings, "warm median",statistics.median(timings[1:]), flush=True)
