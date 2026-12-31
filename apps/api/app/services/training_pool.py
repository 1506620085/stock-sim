"""随机抽取本地行情，开局日期限制不截断前后的训练窗口。"""

from datetime import date, datetime, timedelta, timezone
from random import randint

from fastapi import HTTPException
from sqlalchemy import and_, func, literal, or_
from sqlmodel import Session, select

from app.models import Instrument, KlineDaily, WatchlistItem


_MARKET_TZ = timezone(timedelta(hours=8))
# 沪深北市场 15:00 收盘，将同步时间减去 UTC 07:00 的偏移后再和交易日比较。
_CLOSE_UTC = timedelta(hours=7)


def _valid_bars(session: Session, adjust_type: str):
    # 盘中同步过、收盘后尚未更新的历史行也不能作为完整日线。
    captured = KlineDaily.source_updated_at
    if session.get_bind().dialect.name == "sqlite":
        closed_at_sync = func.date(captured, "-7 hours")
    else:
        closed_at_sync = func.date(func.timezone("UTC", captured) - _CLOSE_UTC)
    return and_(
        KlineDaily.adjust_type == adjust_type,
        KlineDaily.trade_date < datetime.now(_MARKET_TZ).date(),
        or_(captured.is_(None), KlineDaily.trade_date <= closed_at_sync),
        KlineDaily.volume > 0,
        KlineDaily.low > 0,
        KlineDaily.open.between(KlineDaily.low, KlineDaily.high),
        KlineDaily.close.between(KlineDaily.low, KlineDaily.high),
    )


def draw_window(
    session: Session,
    *,
    pool: str,
    asset_type: str,
    adjust_type: str,
    days: int,
    history: int,
    start_from: date | None,
    start_to: date | None,
    chosen_id: int | None = None,
) -> tuple[Instrument, list[KlineDaily]]:
    """先等概率抽标的，再在该标的的可选开局日中等概率抽一天。"""
    if pool not in {"all", "watchlist"} or asset_type not in {"all", "stock", "etf"}:
        raise HTTPException(400, "请选择有效的训练范围和标的类型")
    if adjust_type not in {"qfq", "hfq", "none"} or days < 1 or history < 0:
        raise HTTPException(400, "请检查复权方式、训练天数和预热天数")
    if start_from and start_to and start_from > start_to:
        raise HTTPException(400, "开局日期范围的起始日不能晚于截止日")

    valid = _valid_bars(session, adjust_type)
    dates = (
        select(KlineDaily.instrument_id, KlineDaily.trade_date)
        .join(Instrument, Instrument.id == KlineDaily.instrument_id)
        .where(valid, Instrument.is_active.is_(True), Instrument.asset_type.in_(("stock", "etf")))
    )
    if chosen_id is not None:
        dates = dates.where(Instrument.id == chosen_id)
    if pool == "watchlist":
        dates = dates.join(WatchlistItem, WatchlistItem.instrument_id == Instrument.id)
    if asset_type != "all":
        dates = dates.where(Instrument.asset_type == asset_type)
    distinct_days = dates.distinct().subquery()

    # 每个交易日只计一次。开局下标为 [before, through) 和 [history, total-days] 的交集。
    day = distinct_days.c.trade_date
    total = func.count()
    before = func.count().filter(day < start_from) if start_from else literal(0)
    through = func.count().filter(day <= start_to) if start_to else total
    counts = (
        select(
            distinct_days.c.instrument_id,
            total.label("total"),
            before.label("before"),
            through.label("through"),
        )
        .group_by(distinct_days.c.instrument_id)
        .subquery()
    )
    c = counts.c
    candidate = session.exec(
        select(Instrument, c.total, c.before, c.through)
        .join(counts, c.instrument_id == Instrument.id)
        .where(c.total >= history + days, c.through > history, c.total - c.before >= days, c.before < c.through)
        .order_by(func.random())
        .limit(1)
    ).first()
    if candidate is None:
        scope = "自选列表" if pool == "watchlist" else "本地行情库"
        raise HTTPException(
            400,
            f"{scope}中没有符合条件的标的。开局前需要 {history} 根日线，含开局当天还需 {days} 根。"
            "请先同步对应复权方式的日线，或放宽开局日期范围、缩短训练周期。",
        )

    instrument, size, lower, upper = candidate
    start = randint(max(history, lower), min(size - days, upper - 1))
    # 仅对抽中的标的按日期择取最新行情源，且仅将所需窗口的完整日线读入内存。
    ranked = (
        select(
            KlineDaily.id,
            func.row_number().over(
                partition_by=KlineDaily.trade_date,
                order_by=(KlineDaily.source_updated_at.desc().nulls_last(), KlineDaily.id.desc()),
            ).label("rank"),
        )
        .where(valid, KlineDaily.instrument_id == instrument.id)
        .subquery()
    )
    bars = session.exec(
        select(KlineDaily)
        .join(ranked, ranked.c.id == KlineDaily.id)
        .where(ranked.c.rank == 1)
        .order_by(KlineDaily.trade_date)
        .offset(start - history)
        .limit(history + days)
    ).all()
    if (
        len(bars) != history + days
        or (start_from and bars[history].trade_date < start_from)
        or (start_to and bars[history].trade_date > start_to)
    ):
        raise HTTPException(409, "抽取期间行情已变化，请重新开始训练")
    return instrument, list(bars)
