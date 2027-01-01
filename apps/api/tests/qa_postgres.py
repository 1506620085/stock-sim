"""Opt-in regression against a restored QA database served on loopback."""
import os
from uuid import uuid4
import requests

if os.environ.get("STOCK_QA") != "isolated" or not __debug__:
    raise RuntimeError("Requires STOCK_QA=isolated and enabled assertions")
base = "http://127.0.0.1:18001/api/"
assert requests.get(base+"qa/isolated", timeout=5).json()=={"isolated":True}
key = uuid4().hex

def req(path, data=None, method=None, account=1, expected=None):
    r = requests.request(method or ("POST" if data is not None else "GET"), base+path,
                         json=data, headers={"X-Account-Id": str(account)}, timeout=30)
    assert r.status_code == expected if expected else r.ok, (path, r.status_code, r.text[:300])
    return r.json() if r.content else None

a = req("business/accounts",dict(name="QA-"+key,cash=100000))
def qa(*args, **kwargs):
    return req(*args,account=a,**kwargs)

assert not qa("replay-sessions")
source = req("replay-sessions")[0]
sid = qa("replay-sessions", {**source,"name":"QA"})["id"]
root = f"replay-sessions/{sid}"
req(root,expected=404)
trade = dict(side="buy",quantity=100,request_id=key)
qa(f"business/plans/{sid}",dict(max_position=0.001),"PUT")
qa(root+"/trades",trade,expected=409)
qa(f"business/plans/{sid}",{},"PUT")
buy = qa(root+"/trades",trade)
assert buy["id"]==qa(root+"/trades",trade)["id"]
req("trades/"+str(buy["id"]),{},method="PATCH",expected=404)
sell = qa(root+"/trades",dict(side="sell",quantity=50,request_id=key+"s"))
report = qa(f"business/report/{sid}")
assert report["audit_delta"]==0 and report["difference"]==0 and report["rows"][-1]["position"]==50
assert qa(f"business/snapshots/{sid}",{})>0
qa(root+"/last-trade/"+str(sell["id"])+"?expected_date="+source["current_date"],method="DELETE")
assert qa(f"business/report/{sid}")["rows"][-1]["position"]==100
args=dict(operation_id=key)
assert qa(root+"/clear-trades",args)==qa(root+"/clear-trades",args)
assert qa(f"business/report/{sid}")["audit_delta"]==0
qa("account/reset",dict(clear_trades=True,starting_cash=12345))
assert qa("account")["starting_cash"]==12345 and req("account")["starting_cash"]!=12345
print("PASS scoped trading, risk, retry, FIFO, snapshots, undo, settlement and reset")
for kind in ("journal-entries","trading-rules"):
    p="notes/"+kind
    field="reason" if kind=="journal-entries" else "title"
    original=req(p,dict(entry_date="2025-01-06",side="buy",symbol_name="QA",reason="QA",title="QA"))
    url=p+"/"+str(original["id"])
    req(url,{field:"edited"},"PATCH")
    rev=req("business/revisions")[0]
    assert rev["item_id"]==original["id"]
    req("business/revisions/"+str(rev["id"]),{})
    req(url,method="DELETE")
    trash=req("business/revisions?trash=true")[0]
    assert trash["content"][field]=="QA"
    req("business/revisions/"+str(trash["id"]),{})
    assert any(x["id"]==original["id"] for x in req(p))
    print("PASS",kind)
run=req("training",dict(days=10,history=20))
assert not run["symbol"] and not any(b["date"] for b in run["bars"])
path="training/"+str(run["id"])+"/decisions"
for day,side in enumerate(["buy","sell","finish"],1):
    payload=dict(day=day,side=side,quantity=0 if day==3 else 100)
    r=req(path,payload)
    assert r==req(path,payload)
assert r["symbol"] and r["day"]==3
repeat=req("business/practice/"+str(run["id"]),{})
assert repeat["bars"]==run["bars"]
req("training/"+str(repeat["id"])+"/decisions",dict(day=1,side="finish"))
print("PASS blind training, decisions, early stop, repeat")
