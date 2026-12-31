"""Replay reports and note recovery. All account-specific SQL binds the selected account."""
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

from app.core.database import get_session
from app.models.core import SimulationAccount, Trade, TradingRule, TrainingRun
from app.routers.ledger import session_ledger
from app.routers.notes import node_depth
from app.routers.trades import ensure_replay_session, account_row
from app.routers.training import _save, ACTIVE_CONFLICT

router = APIRouter(prefix="/api/business", tags=["business"])
db = Depends(get_session)


def rows(session, sql, **values):
    return [dict(r) for r in session.execute(text(sql), values).mappings()]


@router.get("/accounts")
def accounts(session: Session = db):
    return rows(session, "SELECT id,name,starting_cash FROM simulation_account ORDER BY id")


class Account(BaseModel):
    name: str = Field(min_length=1, max_length=48)
    cash: Decimal = Field(gt=0, le=10**12, decimal_places=2)


@router.post("/accounts")
def create_account(payload: Account, session: Session = db):
    if not payload.name.strip():
        raise HTTPException(400, "请输入账户名称")
    key = session.scalar(text("SELECT nextval('replay_account_seq')"))
    session.add(SimulationAccount(id=key, name=payload.name.strip(), starting_cash=payload.cash, initialized=True))
    try:
        session.commit()
    except IntegrityError as exc:
        raise HTTPException(409, "账户名已存在") from exc
    return key


class Plan(BaseModel):
    max_position: Decimal | None = Field(None, gt=0, le=100)
    max_loss: Decimal | None = Field(None, gt=0, le=10**12)
    stop: Decimal | None = Field(None, gt=0, le=10**9)
    target: Decimal | None = Field(None, gt=0, le=10**9)
    rule_id: int | None = None


@router.get("/plans/{sid}")
def read_plan(sid: int, session: Session = db):
    ensure_replay_session(sid, session)
    result = rows(session, "SELECT * FROM risk_plans WHERE session_id=:sid", sid=sid)
    return result[0] if result else {}


@router.put("/plans/{sid}")
def plan(sid: int, data: Plan, session: Session = db):
    ensure_replay_session(sid, session, lock=True)
    if data.max_loss and not data.stop:
        raise HTTPException(400, "设置单笔损失限额时请填写止损价")
    if data.stop and data.target and data.stop >= data.target:
        raise HTTPException(400, "止盈价须高于止损价")
    if data.rule_id is not None:
        rule = session.get(TradingRule, data.rule_id)
        if not rule or rule.node_type != "doc":
            raise HTTPException(400, "所选规则不存在")
    session.execute(text("""INSERT INTO risk_plans VALUES(:sid,:max_position,:max_loss,:stop,:target,:rule_id)
        ON CONFLICT(session_id) DO UPDATE SET max_position=:max_position,max_loss=:max_loss,
        stop=:stop,target=:target,rule_id=:rule_id"""), dict(sid=sid, **data.model_dump()))
    session.commit()
    return True


@router.put("/marks/{tid}")
def mark(tid: int, reason: str = Query(max_length=200), session: Session = db):
    trade = session.get(Trade, tid)
    if trade is None:
        raise HTTPException(404, "交易不存在")
    replay = ensure_replay_session(trade.session_id, session, lock=True)
    if replay.hide_future and trade.trade_date > replay.current_date:
        raise HTTPException(409, "该成交不在当前复盘范围内")
    session.execute(text("""INSERT INTO trade_marks(trade_id,violation) VALUES(:tid,:v)
        ON CONFLICT(trade_id) DO UPDATE SET violation=:v"""), {"tid": tid, "v": reason.strip()})
    session.commit()
    return True


def snapshots(report, aid):
    cash = report["base"]
    index = 0
    result = []
    for point in report["curve"]:
        while index < len(report["rows"]) and report["rows"][index]["day"] <= point["day"]:
            cash = report["rows"][index]["cash"]
            index += 1
        result.append(dict(aid=aid, sid=report["session_id"], day=point["day"], cash=round(cash, 8),
                           value=round(point["equity"] - cash, 8), equity=round(point["equity"], 8)))
    return result


@router.post("/snapshots/{sid}")
def capture(sid: int, session: Session = db):
    aid = session.info["account_id"]
    account_row(session, read_only=True)
    ensure_replay_session(sid, session, lock=True)
    points = snapshots(session_ledger(sid, "close", session), aid)
    if points:
        session.execute(text("""INSERT INTO daily_assets(account_id,session_id,day,cash,market_value,equity)
            VALUES(:aid,:sid,:day,:cash,:value,:equity)
            ON CONFLICT(account_id,session_id,day) DO NOTHING"""), points)
    session.commit()
    return len(points)


@router.get("/archive")
def archived_history(offset: int = Query(0, ge=0), session: Session = db):
    aid = session.info["account_id"]
    return rows(session, """SELECT h.id,h.created_at,h.action,h.item_id,h.session_id,h.delta,
        coalesce(h.new_row,h.old_row)->>'trade_date' AS day
        FROM business_history h LEFT JOIN replay_sessions s ON s.id=h.session_id
        WHERE h.account_id=:aid AND (s.id IS NULL OR NOT s.hide_future OR
          (coalesce(h.new_row,h.old_row)->>'trade_date')::date <= s.current_date)
        ORDER BY h.id DESC LIMIT 51 OFFSET :offset""", aid=aid, offset=offset)


@router.get("/report/{sid}")
def report(sid: int, session: Session = db):
    aid = session.info["account_id"]
    data = session_ledger(sid, "close", session)
    end = data["as_of"]
    plan_rows = rows(session, "SELECT * FROM risk_plans WHERE session_id=:sid", sid=sid)
    data["plan"] = plan_rows[0] if plan_rows else {}
    data["marks"] = rows(session, """SELECT trade_id,violation,r.title FROM trade_marks m
        JOIN trades t ON t.id=m.trade_id LEFT JOIN trading_rules r ON r.id=m.rule_id
        WHERE t.session_id=:sid AND t.account_id=:aid AND t.trade_date<=:end""", sid=sid, aid=aid, end=end)
    data["history"] = rows(session, """SELECT id,created_at,action,item_id,entity,delta,
        coalesce(new_row,old_row)->>'trade_date' AS day,old_row->>'note' AS old_note,new_row->>'note' AS note
        FROM business_history WHERE account_id=:aid AND (session_id IS NULL OR
        (session_id=:sid AND (coalesce(new_row,old_row)->>'trade_date')::date<=:end)) ORDER BY id DESC""",
        aid=aid, sid=sid, end=end)
    data["audit_delta"] = round(Decimal(str(data["cash"])) - sum(h["delta"] for h in data["history"]), 2)
    data["mismatches"] = rows(session, """WITH sums AS (
        SELECT item_id,sum(delta) balance FROM business_history WHERE account_id=:aid AND session_id=:sid
        AND (coalesce(new_row,old_row)->>'trade_date')::date<=:end GROUP BY item_id),
        actual AS (SELECT id,row_cash('trades',to_jsonb(t)) amount FROM trades t
        WHERE session_id=:sid AND account_id=:aid AND trade_date<=:end)
        SELECT coalesce(item_id,id) AS id FROM sums FULL JOIN actual ON item_id=id
        WHERE coalesce(balance,0)<>coalesce(amount,0)""", aid=aid, sid=sid, end=end)
    data["assets"] = rows(session, """SELECT day,cash,market_value,equity,captured_at FROM daily_assets
        WHERE account_id=:aid AND session_id=:sid AND day<=:end ORDER BY day DESC""", aid=aid,sid=sid,end=end)
    data["benchmark"] = rows(session, """SELECT day,price FROM benchmark_close WHERE day BETWEEN :start AND :end
        ORDER BY day""", start=data["curve"][0]["day"] if data["curve"] else end, end=end)
    return data


@router.get("/revisions")
def revisions(trash: bool = False, offset: int = Query(0, ge=0), session: Session = db):
    return rows(session, """SELECT id,created_at,item_id,entity,action,old_row AS content,
        EXISTS(SELECT FROM business_history x WHERE x.entity=h.entity AND x.item_id=h.item_id AND x.id>h.id) AS newer
        FROM business_history h WHERE entity IN ('trading_rules','journal_entries')
        AND old_row IS NOT NULL AND ((:trash AND new_row IS NULL AND restored_at IS NULL)
        OR (NOT :trash AND new_row IS NOT NULL)) ORDER BY id DESC LIMIT 31 OFFSET :start""",
        trash=trash,start=offset)


@router.post("/revisions/{key}")
def restore(key: int, session: Session = db):
    items = rows(session, """SELECT * FROM business_history WHERE id=:key AND entity IN
        ('journal_entries','trading_rules') AND old_row IS NOT NULL FOR UPDATE""", key=key)
    if not items or items[0]["restored_at"]:
        raise HTTPException(409, "该版本不存在或已恢复")
    item = items[0]
    table = item["entity"]
    deleted = item["new_row"] is None
    pending = [item]
    if deleted and table == "trading_rules":
        pending = rows(session, """SELECT * FROM business_history WHERE batch=:batch AND entity='trading_rules'
            AND new_row IS NULL AND restored_at IS NULL ORDER BY id FOR UPDATE""", batch=item["batch"])
    count = len(pending)
    while pending:
        ids = {r["item_id"] for r in pending}
        ready = [r for r in pending if r["old_row"].get("parent_id") not in ids]
        if not ready:
            raise HTTPException(409, "目录结构异常，无法恢复")
        for record in ready:
            content = record["old_row"]
            params = {"key": record["id"], "id": record["item_id"]}
            if deleted:
                parent = content.get("parent_id")
                if parent:
                    folder = session.get(TradingRule, parent)
                    if not folder or folder.node_type != "folder":
                        raise HTTPException(409, "请先恢复原父目录")
                    node_depth(session, parent)
                session.execute(text(f"""INSERT INTO {table} SELECT (jsonb_populate_record(NULL::{table},
                    old_row || jsonb_build_object('updated_at',now()))).* FROM business_history WHERE id=:key"""),params)
                session.execute(text("UPDATE business_history SET restored_at=now() WHERE id=:key"),params)
            else:
                fields = ("title,body,category,status,tags" if table=="trading_rules"
                          else "entry_date,side,symbol_code,symbol_name,price,quantity,reason,plan_note,emotion_score,emotion_note,result_note,tags,rule_ids")
                result = session.execute(text(f"""UPDATE {table} SET ({fields})=(
                    SELECT {fields} FROM jsonb_populate_record(NULL::{table},(SELECT old_row FROM business_history WHERE id=:key))
                    ),updated_at=now() WHERE id=:id"""),params)
                if not result.rowcount:
                    raise HTTPException(409, "请先从回收站恢复该记录")
            pending.remove(record)
    session.commit()
    return count


@router.get("/related")
def related(session: Session = db):
    return rows(session, """SELECT left_id,right_id FROM note_links
        JOIN trading_rules a ON a.id=left_id JOIN trading_rules b ON b.id=right_id""")


@router.put("/related/{a}/{b}")
def relate(a: int, b: int, enabled: bool, session: Session = db):
    if a==b:
        raise HTTPException(400, "请选择两篇不同的笔记")
    for key in sorted((a,b)):
        item = session.get(TradingRule,key,with_for_update=True)
        if not item or item.node_type!="doc":
            raise HTTPException(404,"笔记不存在")
    query = ("INSERT INTO note_links VALUES(:a,:b) ON CONFLICT DO NOTHING" if enabled else
             "DELETE FROM note_links WHERE left_id=:a AND right_id=:b")
    session.execute(text(query),dict(a=min(a,b),b=max(a,b)))
    session.commit()
    return True


@router.get("/links")
def links(session: Session = db):
    return rows(session, """SELECT t.id,t.session_id,t.trade_date,t.side,m.rule_id,m.violation
        FROM trades t JOIN replay_sessions s ON t.session_id=s.id LEFT JOIN trade_marks m ON m.trade_id=t.id
        WHERE t.account_id=:aid AND (NOT s.hide_future OR t.trade_date<=s.current_date)
        ORDER BY t.trade_date DESC,t.id DESC""", aid=session.info["account_id"])


@router.put("/links/{tid}")
def link(tid: int, rule: int, session: Session = db):
    trade = session.get(Trade,tid)
    doc = session.get(TradingRule,rule) if rule else None
    if not trade or (rule and (not doc or doc.node_type != "doc")):
        raise HTTPException(404, "成交或笔记不存在")
    replay = ensure_replay_session(trade.session_id,session,lock=True)
    if replay.hide_future and trade.trade_date > replay.current_date:
        raise HTTPException(409, "成交不在可见范围")
    session.execute(text("""INSERT INTO trade_marks(trade_id,rule_id) VALUES(:tid,:rule)
        ON CONFLICT(trade_id) DO UPDATE SET rule_id=:rule"""), dict(tid=tid,rule=rule or None))
    session.commit()
    return True


@router.get("/practice")
def practice(session: Session = db):
    return dict(runs=rows(session, """SELECT summary FROM training_runs WHERE status<>'active' ORDER BY id DESC"""),
                errors=rows(session, "SELECT * FROM training_errors ORDER BY run_id DESC,day"))


@router.put("/practice/{key}")
def bookmark(key: int, reason: str = Query(max_length=300), day: int = Query(0, ge=0), session: Session = db):
    original = session.get(TrainingRun, key)
    if not original or original.status=="active" or day > len(original.decisions):
        raise HTTPException(409, "只能收藏已结束训练的有效决策，填 0 收藏整局")
    args = dict(id=key,day=day,msg=reason.strip())
    if reason.strip():
        session.execute(text("""INSERT INTO training_errors VALUES(:id,:day,:msg)
            ON CONFLICT(run_id,day) DO UPDATE SET reason=:msg"""),args)
    else:
        session.execute(text("DELETE FROM training_errors WHERE run_id=:id AND day=:day"),args)
    session.commit()
    return True


@router.post("/practice/{key}")
def repeat(key: int, session: Session = db):
    original = session.get(TrainingRun, key)
    if not original or original.status=="active":
        raise HTTPException(409, "请先结束训练")
    try:
        return _save(session, TrainingRun(settings=original.settings, market=original.market))
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(409, ACTIVE_CONFLICT) from exc
