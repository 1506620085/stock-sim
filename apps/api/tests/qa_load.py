"""Bounded loopback-only load and transactional checks on the dedicated QA server."""
import os
import threading
import sys
from concurrent.futures import ThreadPoolExecutor
from math import ceil
from time import perf_counter, sleep
from uuid import uuid4
import requests

base = "http://127.0.0.1:18001/api/"
if not (__debug__ and os.getenv("STOCK_QA") == "isolated" and
        requests.get(base + "qa/isolated", timeout=5).json() == {"isolated": True}):
    raise RuntimeError("Isolated QA service required")

local = threading.local()
key = uuid4().hex


def request(path, account=1, payload=None, method=None, expected=None):
    if not hasattr(local, "client"):
        local.client = requests.Session()
    start = perf_counter()
    r = local.client.request(method or ("GET" if payload is None else "POST"), base + path,
                             headers={"X-Account-Id": str(account)}, json=payload, timeout=20)
    elapsed = (perf_counter() - start) * 1000
    assert r.status_code in (expected or (200, 201, 204)), (path, r.status_code, r.text[:160])
    assert len(r.headers["X-Request-Id"]) == 32 and "app;dur=" in r.headers["Server-Timing"]
    return r.status_code, r.json() if r.content else None, elapsed


source = request("replay-sessions")[1][0]
aid = request("business/accounts", payload={"name": "load-" + key, "cash": 1000000})[1]
sid = request("replay-sessions", aid, {**source, "name": "concurrency"})[1]["id"]
root = f"replay-sessions/{sid}"
trade = {"side":"buy", "quantity":100, "request_id":key, "expected_date":source["current_date"]}
summary = lambda: request("stats/summary", aid)[1]
assert summary()["total_trades"] == 0
other = request("stats/summary")[1]["total_trades"]


def burst(job):
    gate = threading.Barrier(12, timeout=10)
    def run(i):
        gate.wait()
        return job(i)
    with ThreadPoolExecutor(max_workers=12) as pool:
        return list(pool.map(run, range(12)))


orders = burst(lambda i: request(root+"/trades", aid, trade))
assert len({r[1]["id"] for r in orders}) == 1
assert summary()["total_trades"] == 1
request(root+"/trades", aid, {**trade,"quantity":200}, expected=(409,))
sells = burst(lambda i: request(root+"/trades", aid, {
    **trade, "side":"sell", "request_id":key+str(i)}, expected=(201,409)))
assert sum(r[0]==201 for r in sells) == 1
sell = next(r[1] for r in sells if r[0]==201)
stats = summary()
assert stats["total_trades"] == 2 and request("stats/summary")[1]["total_trades"] == other
assert request("account",aid)[1]["realized"] == stats["realized_pnl"]
assert request(root+"/pnl",aid)[1]["realized"] == stats["realized_pnl"]
assert request(f"account/ledger/{sid}",aid)[1]["difference"] == 0
request(root+"/last-trade/"+str(sell["id"])+"?expected_date="+source["current_date"],aid,method="DELETE")
assert summary()["total_trades"] == 1
for i, r in enumerate(sells):
    if r[0] == 201:
        request(root+"/trades",aid,{**trade,"side":"sell","request_id":key+str(i)},expected=(409,))
receipts = burst(lambda i: request(root+"/clear-trades",aid,{"operation_id":key}))
assert all(r[1] == receipts[0][1] for r in receipts)
assert len(request("account/settlements",aid)[1]["rows"]) == 1
assert request(f"business/report/{sid}",aid)[1]["audit_delta"] == 0
assert summary()["total_trades"] == 0
request(root+"/trades",aid,trade,expected=(409,))
print("PASS 3 x 12 concurrent submissions, stale retries, account isolation, P&L and invalidation", flush=True)

notes = "notes/journal-entries"
ids = []
for i in range(28):
    row = request(notes, aid, dict(entry_date="2025-01-06",side="buy",tags=[key],
                  reason="ＡＢＣ %_ "+str(i),symbol_name="load"))[1]
    ids.append(row["id"])
for offset in (0, 10, 20):
    rows = request(notes+f"?tag={key}&search=abc%20%25_&limit=10&offset={offset}",aid)[1]
    assert [r["id"] for r in rows] == ids[::-1][offset:offset+10], rows[:1]
request(notes+"?limit=501",aid,expected=(422,))
print("PASS journal paging, literal wildcard, Unicode and validation", flush=True)

paths = ["watchlist", "instruments", "replay-sessions", root+"/trades", root+"/pnl", "training",
         "business/accounts", "business/practice", f"business/report/{sid}", "account/settlements",
         "account", "stats/summary", "stats/summary?mark_basis=close", "trades?limit=50",
         "notes/journal-catalog", notes+"?limit=25", "notes/trading-rules", "settings/fee-templates",
         "market-ops", "health/db"]


# Optionally interleave a populated benchmark account with the freshly settled one.
heavy = []
if len(sys.argv) == 3:
    bench, bench_sid = map(int, sys.argv[1:])
    assert request("stats/summary", bench)[1]["total_trades"] == 2000
    heavy = ["account", "stats/summary", "trades?limit=50", f"account/ledger/{bench_sid}"]


def hit(i):
    index = i % (len(paths) + len(heavy))
    if index >= len(paths):
        path = heavy[index - len(paths)]
        _, data, ms = request(path, bench)
        if path == "stats/summary":
            assert data["total_trades"] == 2000 and data["realized_pnl"] == -102000
        elif path == "account":
            assert data["realized"] == -102000
        elif path.startswith("account/ledger"):
            assert data["difference"] == 0 and len(data["rows"]) == 2000
        else:
            assert len(data) == 50
        return ms
    path = paths[index]
    _, data, ms = request(path, aid)
    if path.startswith("stats/"):
        assert data["total_trades"] == 0
    return ms


for workers in (4, 12, 24):
    start = perf_counter()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        times = sorted(pool.map(hit, range(workers*3*(len(paths)+len(heavy)))))
    duration = perf_counter() - start
    percentiles = [round(times[ceil(len(times)*p)-1], 1) for p in (.50,.95,.99)]
    print(workers, "clients", len(times), "requests", round(len(times)/duration,1),
          "req/s p50/p95/p99 ms", percentiles, flush=True)
assert request(f"business/report/{sid}",aid)[1]["audit_delta"] == 0


# Optional one-minute mixed run. Use a separate account so empty-account checks stay meaningful.
if os.environ.get("QA_MIXED") == "1":
    writer = request("business/accounts", payload={"name": "writer-" + key, "cash": 1000000})[1]
    session_id = request("replay-sessions", writer, {**source, "name":"mixed"})[1]["id"]
    request(f"business/plans/{session_id}", writer, {"max_position": 90}, method="PUT")
    trade_url = f"replay-sessions/{session_id}/trades"
    until = perf_counter() + 60

    def write_pairs():
        pairs = 0
        while perf_counter() < until:
            for side in ("buy", "sell"):
                payload = {**trade, "side":side, "request_id":uuid4().hex}
                first = request(trade_url, writer, payload)[1]
                assert request(trade_url, writer, payload)[1]["id"] == first["id"]
            pairs += 1
            assert request("stats/summary", writer)[1]["total_trades"] == pairs * 2
            sleep(0.5)
        return pairs

    def read_loop(i):
        count = 0
        while perf_counter() < until:
            if count % 4 == 0:
                state = request("stats/summary", writer)[1]
                assert state["total_trades"] == state["buy_count"] + state["sell_count"]
                assert 0 <= state["buy_count"] - state["sell_count"] <= 1
                assert state["operation_count"] == state["sell_count"]
            else:
                hit(i + count)
            count += 1
            sleep(0.05)
        return count

    with ThreadPoolExecutor(max_workers=8) as pool:
        writes = pool.submit(write_pairs)
        reads = sum(pool.map(read_loop, range(7)))
        pairs = writes.result()
    final = request(f"business/report/{session_id}", writer)[1]
    assert final["audit_delta"] == final["difference"] == final["cost"] == 0
    assert len(final["rows"]) == pairs * 2
    assert final["realized"] == request("stats/summary",writer)[1]["realized_pnl"]
    print("PASS mixed 60s", reads, "reader requests", pairs, "pairs with retries and reconciliation")
