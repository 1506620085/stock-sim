from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlmodel import Session, select

from app.core.database import get_session
from app.models import Instrument
from app.services.market_data.akshare_provider import _load_akshare, _symbol_from_code, MarketDataError
from app.services.market_data.sync import sync_daily_bars

router = APIRouter(prefix="/api/market-ops", tags=["market"])
db = Depends(get_session)
Adjust = Literal["qfq","hfq","none"]


def catalog_rows(ak, kind):
    def normalize(frame):
        items = {}
        for row in frame.to_dict("records"):
            raw = str(row.get("code", row.get("代码", ""))).strip().lower()
            if raw[:2] in {"sz","sh","bj"}:
                raw = raw[2:]
            name = str(row.get("name", row.get("名称", ""))).strip()
            if not raw.isdigit() or len(raw)>6 or not int(raw) or name.lower() in {"","nan","none"}:
                continue
            symbol = _symbol_from_code(raw.zfill(6))
            items[symbol] = dict(symbol=symbol, name=name, kind=kind)
        return list(items.values())

    if kind == "stock":
        return normalize(ak.stock_info_a_code_name())
    try:
        primary = normalize(ak.fund_etf_spot_em())
        if len(primary) >= 10:
            return primary
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return normalize(ak.fund_etf_category_sina(symbol="ETF基金"))


def log(session, symbol, success, message, written=0):
    session.execute(text("""INSERT INTO market_sync_log(symbol,success,message,written)
         VALUES(:symbol,:ok,:msg,:n)"""),dict(symbol=symbol,ok=success,msg=message[:300],n=written))
    session.commit()


@router.get("")
def overview(session: Session = db):
    return dict(logs=session.execute(text("SELECT * FROM market_sync_log ORDER BY id DESC LIMIT 40")).mappings().all(),
                size=session.scalar(text("SELECT count(*) FROM market_catalog")),
                latest=session.scalar(text("SELECT max(day) FROM market_calendar")),
                instruments=session.execute(text("""SELECT DISTINCT i.id,i.symbol,i.name FROM instruments i
                    JOIN watchlist_items w ON w.instrument_id=i.id ORDER BY i.symbol""")).mappings().all())


@router.post("/refresh/{kind}")
def refresh(kind: Literal["stock","etf","calendar","benchmark"], session: Session = db):
    try:
        ak = _load_akshare()
        if kind in ("stock", "etf"):
            data = catalog_rows(ak,kind)
            if len(data)<10:
                raise ValueError
            session.execute(text("DELETE FROM market_catalog WHERE kind=:kind"),dict(kind=kind))
            session.execute(text("""INSERT INTO market_catalog VALUES(:symbol,:name,:kind)
                ON CONFLICT(symbol) DO UPDATE SET name=:name,kind=:kind"""),data)
            session.execute(text("""UPDATE instruments i SET name=c.name,updated_at=now() FROM market_catalog c
                WHERE c.kind=:kind AND c.symbol=i.symbol AND i.name<>c.name"""),dict(kind=kind))
        elif kind=="calendar":
            data = [dict(day=date.fromisoformat(str(d)[:10])) for d in ak.tool_trade_date_hist_sina()["trade_date"]]
            if not data:
                raise ValueError
            session.execute(text("INSERT INTO market_calendar VALUES(:day) ON CONFLICT DO NOTHING"), data)
        else:
            data = [dict(day=date.fromisoformat(str(r["date"])[:10]),price=float(r["close"]))
                    for r in ak.stock_zh_index_daily(symbol="sh000300").to_dict("records") if float(r["close"])>0]
            if not data:
                raise ValueError
            session.execute(text("""INSERT INTO benchmark_close VALUES(:day,:price)
                 ON CONFLICT(day) DO UPDATE SET price=:price"""),data)
        log(session,kind,True,"基础数据更新完成",len(data))
        return len(data)
    except Exception as exc:
        session.rollback()
        log(session,kind,False,"基础数据更新失败")
        raise HTTPException(503, "上游数据不可用，请稍后重试") from exc


def get_symbol(session, key):
    item = session.get(Instrument,key)
    if not item:
        raise HTTPException(404,"标的不存在")
    return item


@router.get("/quality/{key}")
def quality(key: int, adjust: Adjust = "qfq", session: Session = db):
    item = get_symbol(session,key)
    values = dict(key=key,adjust=adjust,symbol=item.symbol)
    gaps = session.execute(text("""WITH bars AS (SELECT trade_date FROM kline_daily
        WHERE instrument_id=:key AND adjust_type=:adjust AND source='akshare')
        SELECT c.day,h.day IS NOT NULL AS halted FROM market_calendar c
        LEFT JOIN market_halts h ON h.symbol=:symbol AND h.day=c.day
        WHERE c.day BETWEEN (SELECT min(trade_date) FROM bars) AND (SELECT max(trade_date) FROM bars)
        AND NOT EXISTS(SELECT FROM bars WHERE trade_date=c.day) ORDER BY c.day DESC"""),values).mappings().all()
    return dict(gaps=gaps, latest=session.scalar(text("SELECT max(day) FROM market_calendar")))


@router.post("/sync/{key}")
def sync(key: int, adjust: Adjust = "qfq", repair: bool = False, session: Session = db):
    item = get_symbol(session,key)
    symbol = item.symbol
    if repair:
        gaps = quality(key,adjust,session)["gaps"]
        if not gaps:
            raise HTTPException(409,"未发现区间内缺口，请先更新交易日历")
        if item.asset_type=="stock":
            for gap in [r for r in gaps if not r["halted"]][:10]:
                day = gap["day"]
                try:
                    frame = _load_akshare().stock_tfp_em(date=day.strftime("%Y%m%d"))
                    if item.code in set(frame["代码"].astype(str).str.zfill(6)):
                        session.execute(text("INSERT INTO market_halts VALUES(:s,:d) ON CONFLICT DO NOTHING"),
                                        dict(s=symbol,d=day))
                except Exception:
                    # 缺乏停牌证据时保留待核实状态。
                    break
        session.commit()
    for attempt in range(2):
        try:
            _, written, _ = sync_daily_bars(session,item,None,None,adjust,incremental=not repair)
            if not written:
                raise MarketDataError("未返回有效行情")
            log(session,symbol,True,("全量补齐" if repair else "增量更新") + " · " + adjust,written)
            return written
        except MarketDataError as exc:
            session.rollback()
            if attempt:
                log(session,symbol,False,"行情数据同步失败")
                raise HTTPException(503,"行情数据同步失败，请检查上游服务") from exc
