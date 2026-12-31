"""Session cash flows are independent projections against the current account base."""
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlmodel import Session, select

from app.core.database import get_session
from app.models import ReplaySession, Trade
from app.models.core import Settlement
from app.routers.stats import MARK_BASIS_OPTIONS, load_bars_for_mtm
from app.routers.trades import account_row, trade_cash_delta
from app.services.replay.pnl import calculate_closed_trade_details, calculate_fifo_position, calculate_mtm_equity_curve

router = APIRouter(prefix="/api/account", tags=["account"])


@router.get("/settlements")
def settlements(offset: int = Query(0, ge=0), session: Session = Depends(get_session)) -> dict:
    receipts = session.exec(select(Settlement).order_by(
        Settlement.created_at.desc(), Settlement.operation_id.desc()
    ).offset(offset).limit(21)).all()
    return {
        "has_more": len(receipts) > 20,
        "rows": [dict(
            operation_id=r.operation_id, session_id=r.session_id, created_at=r.created_at,
            name=r.result.get("name"), symbol=r.result.get("symbol"), amount=float(r.amount),
            deleted=r.result["request"].get("delete_session", False),
            count=r.result["response"]["cleared_trades"], fee=r.result["response"]["settle_fee"],
            quantity=r.result["response"]["settled_quantity"], price=r.result["response"]["settle_price"],
        ) for r in receipts[:20]],
    }


@router.get("/ledger/{session_id}")
def session_ledger(session_id: int, mark_basis: str = "low", session: Session = Depends(get_session)) -> dict:
    if mark_basis not in MARK_BASIS_OPTIONS:
        raise HTTPException(400, "不支持该估值方式")
    # Same lock order as trading, reset and liquidation.
    account = account_row(session, read_only=True)
    replay = session.get(ReplaySession, session_id, with_for_update={"read": True})
    if replay is None:
        raise HTTPException(404, "会话已删除，请刷新后重选")
    query = select(Trade).where(Trade.session_id == session_id)
    if replay.hide_future:
        query = query.where(Trade.trade_date <= replay.current_date)
    trades = list(session.exec(query.order_by(Trade.trade_date, Trade.id)).all())
    base = account.starting_cash + account.settled_cash + account.reset_offset
    cash = base
    quantity = fees = Decimal(0)
    first_negative = None
    closed = calculate_closed_trade_details(trades)
    by_trade = {item.trade_id: item for item in closed}
    rows = []
    unmatched = False
    for trade in trades:
        delta = trade_cash_delta(trade)
        cash += delta
        fees += trade.fee
        quantity += trade.quantity if trade.side == "buy" else -trade.quantity
        if cash < 0 and first_negative is None:
            first_negative = trade.trade_date
        detail = by_trade.get(trade.id)
        if trade.side == "sell" and (not detail or detail.matched != trade.quantity):
            unmatched = True
        rows.append(dict(
            id=trade.id, day=trade.trade_date, side=trade.side, quantity=float(trade.quantity),
            price=float(trade.price), fee=float(trade.fee), delta=float(delta), cash=float(cash),
            position=float(quantity), realized=float(detail.pnl) if detail else None,
            held_days=float(detail.share_days / detail.matched) if detail else None,
        ))

    position = calculate_fifo_position(trades)
    difference = cash + position.cost - base - position.realized
    win = loss = max_win = max_loss = 0
    for item in closed:
        win = win + 1 if item.pnl > 0 else 0
        loss = loss + 1 if item.pnl < 0 else 0
        max_win, max_loss = max(max_win, win), max(max_loss, loss)
    matched = sum(item.matched for item in closed)
    average_days = sum(item.share_days for item in closed) / matched if matched else None

    sessions = {session_id: replay}
    end = max(replay.current_date, trades[-1].trade_date) if trades else replay.current_date
    quotes = load_bars_for_mtm(session, trades, sessions, trades[0].trade_date if trades else None, end)
    dates: list[date] = []
    offsets = calculate_mtm_equity_curve(trades, sessions, quotes, mark_basis, dates=dates)
    peak = float(base)
    curve = []
    for day, offset in zip(dates, offsets):
        value = float(base) + offset
        peak = max(peak, value)
        curve.append(dict(day=day, equity=value, drawdown=(value / peak - 1) * 100 if peak > 0 else None))

    return dict(
        session_id=session_id, as_of=end, hidden=replay.hide_future, base=float(base),
        starting=float(account.starting_cash), settled=float(account.settled_cash), offset=float(account.reset_offset),
        cash=float(cash), cost=float(position.cost), realized=float(position.realized), fees=float(fees),
        difference=float(difference.quantize(Decimal("0.01"))), first_negative=first_negative, unmatched=unmatched,
        max_win=max_win, max_loss=max_loss, avg_days=float(average_days) if matched else None,
        rows=rows, curve=curve,
    )
