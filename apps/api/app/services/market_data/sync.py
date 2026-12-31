from datetime import date, datetime, timezone
from typing import Any

from sqlalchemy.dialects.postgresql import insert
from sqlmodel import Session, select

from app.models import Instrument, KlineDaily
from app.services.market_data import akshare_provider
from app.services.market_data.types import DailyBar

# psycopg 单条 SQL 参数上限 65535；每行 13 个字段，分批避免超长 INSERT。
UPSERT_BATCH_SIZE = 4000
OVERLAP_DAYS = 10


def _check_bars(bars: list[DailyBar]) -> None:
    seen: set[date] = set()
    for bar in bars:
        values = (bar.open, bar.high, bar.low, bar.close, bar.volume, bar.amount, bar.turnover_rate)
        if (
            bar.trade_date in seen
            or any(value is not None and not value.is_finite() for value in values)
            or bar.volume < 0
            or not bar.low <= min(bar.open, bar.close) <= max(bar.open, bar.close) <= bar.high
        ):
            raise akshare_provider.MarketDataError(f"{bar.trade_date} 行情重复或量价异常，本次未写入。")
        seen.add(bar.trade_date)


def _overlap_changed(previous: list[KlineDaily], bars: list[DailyBar]) -> bool:
    incoming = {bar.trade_date: bar for bar in bars}
    for old in previous:
        new = incoming.get(old.trade_date)
        if new is None:
            return True
        if old.trade_date == date.today():
            continue  # 当天价格可能仍在变化
        if any(round(getattr(new, field), 4) != getattr(old, field) for field in ("open", "high", "low", "close")):
            return True
    return False


def sync_daily_bars(
    session: Session,
    instrument: Instrument,
    start_date: date | None,
    end_date: date | None,
    adjust_type: str,
    source: str = "akshare",
    *,
    incremental: bool = False,
) -> tuple[int, int, date | None]:
    today = date.today()
    previous: list[KlineDaily] = []
    if incremental and start_date is None and end_date is None:
        series = (
            KlineDaily.instrument_id == instrument.id,
            KlineDaily.adjust_type == adjust_type,
            KlineDaily.source == source,
            KlineDaily.trade_date <= today,
        )
        previous = list(session.exec(
            select(KlineDaily).where(*series).order_by(KlineDaily.trade_date.desc()).limit(OVERLAP_DAYS)
        ).all())

    def fetch(start: date | None) -> list[DailyBar]:
        result = akshare_provider.fetch_daily_bars(
            symbol=instrument.symbol,
            asset_type=instrument.asset_type,
            start_date=start,
            end_date=end_date,
            adjust_type=adjust_type,
        )
        valid = [bar for bar in result if bar.trade_date <= today]
        _check_bars(valid)
        return valid

    bars = fetch(previous[-1].trade_date if len(previous) == OVERLAP_DAYS else start_date)
    if previous and _overlap_changed(previous, bars):
        if len(previous) == OVERLAP_DAYS:
            bars = fetch(None)
        # 复权变化时禁止用不完整的全量响应覆盖部分历史。
        stored = session.exec(select(KlineDaily.trade_date).where(*series)).all()
        if not set(stored).issubset({bar.trade_date for bar in bars}):
            raise akshare_provider.MarketDataError("历史行情存在缺口，已保留原数据，请稍后重新同步。")

    now = datetime.now(timezone.utc)
    if not bars:
        return 0, 0, None

    rows = [
        {
            "instrument_id": instrument.id,
            "trade_date": bar.trade_date,
            "open": bar.open,
            "high": bar.high,
            "low": bar.low,
            "close": bar.close,
            "volume": bar.volume,
            "amount": bar.amount,
            "turnover_rate": bar.turnover_rate,
            "adjust_type": adjust_type,
            "source": source,
            "source_updated_at": now,
            "created_at": now,
            "updated_at": now,
        }
        for bar in bars
    ]

    for batch in _chunked(rows, UPSERT_BATCH_SIZE):
        _upsert_kline_rows(session, batch)
    session.commit()

    latest_date = max(bar.trade_date for bar in bars)
    return len(bars), len(bars), latest_date


def _upsert_kline_rows(session: Session, rows: list[dict[str, Any]]) -> None:
    statement = insert(KlineDaily).values(rows)
    update_columns = {
        "open": statement.excluded.open,
        "high": statement.excluded.high,
        "low": statement.excluded.low,
        "close": statement.excluded.close,
        "volume": statement.excluded.volume,
        "amount": statement.excluded.amount,
        "turnover_rate": statement.excluded.turnover_rate,
        "source_updated_at": statement.excluded.source_updated_at,
        "updated_at": statement.excluded.updated_at,
    }
    statement = statement.on_conflict_do_update(
        constraint="uq_kline_daily_identity",
        set_=update_columns,
    )
    session.exec(statement)


def _chunked(items: list[Any], size: int) -> list[list[Any]]:
    if size <= 0:
        raise ValueError("chunk size must be positive")
    return [items[index : index + size] for index in range(0, len(items), size)]
