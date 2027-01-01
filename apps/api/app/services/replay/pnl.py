from collections import deque
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Mapping

from app.models import ReplaySession, Trade


@dataclass(frozen=True)
class PnlSummary:
    quantity: Decimal
    cost: Decimal
    avg_cost: Decimal
    realized: Decimal


@dataclass(frozen=True)
class ClosedTradePnl:
    trade_date: date
    pnl: Decimal
    cost: Decimal
    trade_id: int | None = None
    matched: Decimal = Decimal("0")
    share_days: Decimal = Decimal("0")

    @property
    def return_rate(self) -> Decimal:
        if self.cost <= 0:
            return Decimal("0")
        return self.pnl / self.cost * Decimal("100")


BarQuote = tuple[Decimal, Decimal, Decimal, Decimal]  # open, high, low, close
BarsByInstrumentAdjust = Mapping[tuple[int, str], Mapping[date, BarQuote]]


@dataclass
class Lot:
    quantity: Decimal
    unit_cost: Decimal
    opened: date


def calculate_fifo(
    trades: list[Trade], *, buy_costs: list[tuple[date, Decimal]] | None = None,
) -> tuple[PnlSummary, list[ClosedTradePnl]]:
    """One ordered pass for position, realized P&L and per-sale details."""
    lots: deque[Lot] = deque()
    closed = []
    running_cost = Decimal(0)
    for trade in sorted(trades, key=lambda item: (item.trade_date, item.id or 0, item.created_at)):
        quantity = Decimal(trade.quantity)
        price = Decimal(trade.price)
        fee = Decimal(trade.fee)
        if trade.side == "buy":
            amount = price * quantity + fee
            lots.append(Lot(quantity, amount / quantity, trade.trade_date))
            if buy_costs is not None:
                running_cost += amount
                buy_costs.append((trade.trade_date, running_cost))
            continue

        remaining = quantity
        consumed = share_days = Decimal(0)
        while remaining > 0 and lots:
            lot = lots[0]
            matched = min(lot.quantity, remaining)
            consumed += matched * lot.unit_cost
            share_days += matched * (trade.trade_date - lot.opened).days
            lot.quantity -= matched
            remaining -= matched
            if not lot.quantity:
                lots.popleft()
        if buy_costs is not None:
            running_cost = running_cost - consumed if lots else Decimal(0)
        sold = quantity - remaining
        if sold > 0:
            closed.append(ClosedTradePnl(trade.trade_date, sold * price - fee - consumed,
                                         consumed, trade.id, sold, share_days))

    quantity = sum((lot.quantity for lot in lots), Decimal(0))
    cost = sum((lot.quantity * lot.unit_cost for lot in lots), Decimal(0))
    realized = sum((item.pnl for item in closed), Decimal(0))
    return PnlSummary(quantity, cost, cost / quantity if quantity else Decimal(0), realized), closed


def calculate_fifo_position(trades: list[Trade]) -> PnlSummary:
    return calculate_fifo(trades)[0]


def calculate_closed_trade_details(trades: list[Trade]) -> list[ClosedTradePnl]:
    return calculate_fifo(trades)[1]


def calculate_closed_trade_pnls(trades: list[Trade]) -> list[Decimal]:
    return [item.pnl for item in calculate_closed_trade_details(trades)]


def resolve_mark_price(bar: BarQuote, basis: str) -> Decimal:
    open_, high, low, close = bar
    if basis == "high":
        return high
    if basis == "low":
        return low
    if basis == "open":
        return open_
    if basis == "mid":
        return (high + low) / Decimal("2")
    return close


def calculate_mtm_equity_curve(
    trades: list[Trade],
    sessions_by_id: Mapping[int, ReplaySession],
    bars_by_key: BarsByInstrumentAdjust,
    mark_basis: str = "low",
    *,
    dates: list[date] | None = None,
) -> list[float]:
    """
    持仓期盯市权益偏移曲线（现金从 0 起步）。
    每日：先成交，再按估值口径对未平仓持仓市值计价；返回值供前端加上初始资产后算最大回撤。
    """
    if not trades:
        return []

    ordered = sorted(trades, key=lambda item: (item.trade_date, item.id or 0, item.created_at))
    trades_by_date: dict[date, list[Trade]] = {}
    for trade in ordered:
        trades_by_date.setdefault(trade.trade_date, []).append(trade)

    start_day = ordered[0].trade_date
    end_day = ordered[-1].trade_date
    for trade in ordered:
        session = sessions_by_id.get(trade.session_id)
        if session and session.current_date > end_day:
            end_day = session.current_date

    involved_keys: set[tuple[int, str]] = set()
    for trade in ordered:
        session = sessions_by_id.get(trade.session_id)
        adjust = session.adjust_type if session else "qfq"
        involved_keys.add((trade.instrument_id, adjust))

    timeline: set[date] = set(trades_by_date)
    for key in involved_keys:
        for bar_day in bars_by_key.get(key, {}):
            if start_day <= bar_day <= end_day:
                timeline.add(bar_day)

    if not timeline:
        return []

    cash = Decimal("0")
    lots_by_session: dict[int, deque[Lot]] = {}
    quantities: dict[int, Decimal] = {}
    key_by_session: dict[int, tuple[int, str]] = {}
    last_mark_by_session: dict[int, Decimal] = {}
    curve: list[float] = []

    for day in sorted(timeline):
        for trade in trades_by_date.get(day, []):
            session = sessions_by_id.get(trade.session_id)
            key_by_session[trade.session_id] = (trade.instrument_id, session.adjust_type if session else "qfq")
            quantity = Decimal(trade.quantity)
            price = Decimal(trade.price)
            fee = Decimal(trade.fee)
            lots = lots_by_session.setdefault(trade.session_id, deque())
            held = quantities.get(trade.session_id, Decimal(0))

            if trade.side == "buy":
                cash -= price * quantity + fee
                unit_cost = (price * quantity + fee) / quantity
                lots.append(Lot(quantity, unit_cost, day))
                quantities[trade.session_id] = held + quantity
                continue

            remaining = quantity
            while remaining > 0 and lots:
                lot = lots[0]
                matched = min(lot.quantity, remaining)
                lot.quantity -= matched
                remaining -= matched
                if not lot.quantity:
                    lots.popleft()
            quantities[trade.session_id] = held - (quantity - remaining)
            if remaining < quantity:
                cash += price * (quantity - remaining) - fee

        market_value = Decimal("0")
        for session_id, lots in lots_by_session.items():
            open_qty = quantities[session_id]
            if open_qty <= 0:
                continue
            key = key_by_session[session_id]
            bar = bars_by_key.get(key, {}).get(day)
            if bar is not None:
                mark = resolve_mark_price(bar, mark_basis)
                last_mark_by_session[session_id] = mark
            else:
                mark = last_mark_by_session.get(session_id)
            if mark is None:
                cost = sum((lot.quantity * lot.unit_cost for lot in lots), Decimal("0"))
                mark = cost / open_qty if open_qty > 0 else Decimal("0")
            market_value += open_qty * mark

        curve.append(float(cash + market_value))
        if dates is not None:
            dates.append(day)

    return curve
