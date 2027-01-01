from collections import defaultdict, deque
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlmodel import Session, select

from app.core.database import get_session
from app.models import FeeTemplate, Instrument, KlineDaily, ReplaySession, Trade, TradeReview
from app.models.core import Settlement, SimulationAccount
from app.schemas import (
    AccountResetRequest,
    AccountResetResult,
    PnlSummaryRead,
    SessionClearTradesRequest,
    SessionClearTradesResult,
    SessionImportRequest,
    SessionImportResult,
    TradeCreate,
    TradeRead,
    TradeReviewCreate,
    TradeReviewRead,
    TradeUpdate,
)
from app.services.replay.fees import calculate_template_trade_fee
from app.services.replay.pnl import calculate_fifo_position

router = APIRouter(tags=["trades"])

PRICE_BASIS_OPTIONS = frozenset({"high", "low", "open", "close", "mid"})


def resolve_trade_price(bar: KlineDaily, basis: str) -> Decimal:
    if basis == "high":
        return Decimal(bar.high)
    if basis == "low":
        return Decimal(bar.low)
    if basis == "open":
        return Decimal(bar.open)
    if basis == "close":
        return Decimal(bar.close)
    if basis == "mid":
        return (Decimal(bar.high) + Decimal(bar.low)) / Decimal("2")
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"unsupported price basis: {basis}")


def normalize_price_rule(side: str, price_rule: str | None) -> tuple[str, str]:
    """返回 (price_rule, basis)。缺省：买入最高价、卖出最低价。"""
    default_basis = "high" if side == "buy" else "low"
    if not price_rule:
        basis = default_basis
        return f"{side}_{basis}", basis

    rule = price_rule.strip().lower()
    prefix = f"{side}_"
    if rule.startswith(prefix):
        basis = rule[len(prefix) :]
    elif rule in PRICE_BASIS_OPTIONS:
        basis = rule
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"price_rule must be {side}_<high|low|open|close|mid> or a basis name",
        )

    if basis not in PRICE_BASIS_OPTIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="price_rule basis must be one of high, low, open, close, mid",
        )
    return f"{side}_{basis}", basis


def session_fee_template(session: Session, replay_session: ReplaySession, asset_type: str) -> FeeTemplate | None:
    template = session.get(FeeTemplate, replay_session.fee_template_id) if replay_session.fee_template_id else None
    if template is None:
        template = session.exec(select(FeeTemplate).where(
            FeeTemplate.asset_type == asset_type, FeeTemplate.is_default.is_(True)
        )).first()
    if template and template.asset_type != asset_type:
        raise HTTPException(409, "费率模板与标的类型不匹配")
    return template


def review_snapshot(session: Session, replay: ReplaySession, trades: list[Trade],
                    start_id: int | None, end_id: int | None, options: dict, *, importing=False) -> dict:
    """Rebuild FIFO costs and daily marks from stored executions, never from submitted totals."""
    basis = options.get("sellPriceBasis", "low")
    if not isinstance(basis, str) or basis not in PRICE_BASIS_OPTIONS:
        raise HTTPException(400, "无效的复盘估值方式")
    indices = {t.id: i for i, t in enumerate(trades)}
    start = 0 if start_id is None else indices.get(start_id, -1)
    if end_id is not None:
        end = indices.get(end_id, -1)
        if end < 0:
            raise HTTPException(400, "无效的复盘终点")
        until = trades[end].trade_date
    else:
        if options.get("endDate"):
            try:
                until = date.fromisoformat(str(options["endDate"]))
            except ValueError:
                raise HTTPException(400, "无效的复盘日期")
        elif replay.hide_future and not importing:
            until = replay.current_date
        else:
            until = session.exec(select(KlineDaily.trade_date).where(
                KlineDaily.instrument_id == replay.instrument_id, KlineDaily.adjust_type == replay.adjust_type
            ).order_by(KlineDaily.trade_date.desc())).first()
        if not until:
            raise HTTPException(400, "缺少复盘行情")
        end = sum(t.trade_date <= until for t in trades) - 1
    if start < 0 or end < start or (not importing and replay.hide_future and until > replay.current_date):
        raise HTTPException(400, "复盘区间无效或超出当前复盘日")

    first = trades[start].trade_date
    bars = session.exec(select(KlineDaily).where(
        KlineDaily.instrument_id == replay.instrument_id, KlineDaily.adjust_type == replay.adjust_type,
        KlineDaily.trade_date >= first, KlineDaily.trade_date <= until,
    ).order_by(KlineDaily.trade_date, KlineDaily.source_updated_at)).all()
    marks = {b.trade_date: resolve_trade_price(b, basis) for b in bars}
    if until not in marks or any(t.trade_date not in marks for t in trades[start:end + 1]):
        raise HTTPException(400, "复盘成交日或估值日缺少对应复权行情")

    lots = deque()
    quantity = cost = invested = proceeds = fees = loss = Decimal(0)

    def apply(t: Trade):
        nonlocal quantity, cost
        if t.side == "buy":
            amount = t.price * t.quantity + t.fee
            lots.append((t.quantity, amount / t.quantity))
            cost += amount
            quantity += t.quantity
            return
        remaining = t.quantity
        while remaining:
            if not lots:
                raise HTTPException(409, "复盘区间持仓不足")
            size, unit = lots.popleft()
            matched = min(size, remaining)
            cost -= unit * matched
            quantity -= matched
            remaining -= matched
            if size > matched:
                lots.appendleft((size - matched, unit))
        if not lots:
            cost = Decimal(0)

    for t in trades[:start]:
        apply(t)
    opening = cost
    cursor = start
    for day, mark in marks.items():
        while cursor <= end and trades[cursor].trade_date == day:
            t = trades[cursor]
            apply(t)
            if t.side == "buy":
                invested -= trade_cash_delta(t)
            else:
                proceeds += trade_cash_delta(t)
            fees += t.fee
            cursor += 1
        loss = min(loss, mark * quantity - cost)
    closing = marks[until] * quantity
    capital = opening + invested
    pnl = proceeds + closing - capital
    return dict(version=2, valid=True, startDate=first.isoformat(), endDate=until.isoformat(),
                sellPriceBasis=basis, openingCost=float(opening), closingValue=float(closing),
                invested=float(invested), proceeds=float(proceeds), fee=float(fees), pnl=float(pnl),
                pnlRate=float(pnl * 100 / capital) if capital else 0, maxFloatingLoss=float(loss))


def trade_cash_delta(trade: Trade) -> Decimal:
    gross = Decimal(trade.price) * Decimal(trade.quantity)
    fee = Decimal(trade.fee)
    if trade.side == "buy":
        return -(gross + fee)
    return gross - fee


@router.get("/api/trades", response_model=list[TradeRead])
def list_all_trades(session: Session = Depends(get_session),
                    offset: Annotated[int, Query(ge=0)] = 0,
                    limit: Annotated[int | None, Query(ge=1, le=500)] = None) -> list[Trade]:
    statement = select(Trade).order_by(Trade.trade_date, Trade.id).offset(offset).limit(limit)
    return list(session.exec(statement).all())


def account_row(session: Session, *, read_only: bool = False) -> SimulationAccount:
    # Hold a shared lock during reads so settlement cannot race the FIFO query.
    query = (select(SimulationAccount).where(SimulationAccount.id == session.info.get("account_id", 1))
             .with_for_update(read=read_only).execution_options(populate_existing=True))
    return session.exec(query).one()


def realized_balance(session: Session) -> Decimal:
    groups: dict[int, list[Trade]] = defaultdict(list)
    for trade in session.exec(select(Trade.id, Trade.session_id, Trade.trade_date, Trade.created_at,
                                     Trade.side, Trade.price, Trade.quantity, Trade.fee)):
        groups[trade.session_id].append(trade)
    return sum((calculate_fifo_position(items).realized for items in groups.values()), Decimal("0"))


class LegacyBalance(BaseModel):
    starting_cash: Decimal = Field(ge=0, max_digits=24, decimal_places=8)
    settled_cash: Decimal = Field(max_digits=24, decimal_places=8)
    reset_offset: Decimal = Field(max_digits=24, decimal_places=8)
    retained_pnl: Decimal = Field(max_digits=24, decimal_places=8)


@router.get("/api/account")
def get_account(session: Session = Depends(get_session), include_realized: bool = True) -> dict:
    account = account_row(session, read_only=True)
    return {
        "starting_cash": float(account.starting_cash),
        "settled_cash": float(account.settled_cash),
        "reset_offset": float(account.reset_offset),
        "retained_pnl": float(account.retained_pnl),
        "initialized": account.initialized,
        **({"realized": float(realized_balance(session))} if include_realized else {}),
    }


@router.post("/api/account/import-legacy")
def import_legacy_balance(payload: LegacyBalance, session: Session = Depends(get_session)) -> None:
    account = account_row(session)
    if account.initialized:
        raise HTTPException(409, "已有账户结算或重置记录，不能覆盖")
    for key, value in payload.model_dump().items():
        setattr(account, key, value)
    account.initialized = True
    session.commit()


def valid_quantity(value: Decimal) -> bool:
    return 0 < value < Decimal("1e20") and value == value.quantize(Decimal("0.0001"))


def validate_timeline(session_id: int, session: Session, account: SimulationAccount | None = None) -> list[Trade]:
    # Called with the session row locked. Include later trades after rewinding.
    session.flush()
    trades = list(session.exec(
        select(Trade).where(Trade.session_id == session_id).order_by(Trade.trade_date, Trade.id)
    ).all())
    quantity = Decimal("0")
    cash = account.starting_cash + account.settled_cash + account.reset_offset if account else None
    for trade in trades:
        quantity += trade.quantity if trade.side == "buy" else -trade.quantity
        if trade.quantity <= 0 or quantity < 0:
            detail = f"{trade.trade_date} 持仓不足或数量无效，请检查该日及之后的交易"
            session.rollback()
            raise HTTPException(409, detail)
        if cash is not None:
            cash += trade_cash_delta(trade)
            if cash < 0:
                detail = f"{trade.trade_date} 可用资金不足，请检查该日及之后的交易"
                session.rollback()
                raise HTTPException(409, detail)
    return trades


@router.post("/api/account/reset", response_model=AccountResetResult)
def reset_account(payload: AccountResetRequest, session: Session = Depends(get_session)) -> AccountResetResult:
    mark_operation(session, "RESET")
    if payload.starting_cash is None and not payload.clear_trades:
        return AccountResetResult()
    account = account_row(session)
    session.exec(select(ReplaySession.id).order_by(ReplaySession.id).with_for_update()).all()
    if payload.starting_cash is not None:
        account.starting_cash = payload.starting_cash
    cleared_trades = 0
    cleared_reviews = 0
    if payload.clear_trades:
        reviews = list(session.exec(select(TradeReview)).all())
        for review in reviews:
            session.delete(review)
        cleared_reviews = len(reviews)

        trades = list(session.exec(select(Trade)).all())
        for trade in trades:
            session.delete(trade)
        cleared_trades = len(trades)
        account.settled_cash = account.reset_offset = account.retained_pnl = Decimal("0")
    elif payload.starting_cash is not None:
        net = realized_balance(session) + account.settled_cash
        account.retained_pnl += net + account.reset_offset
        account.reset_offset = -net
    account.initialized = True
    session.commit()
    return AccountResetResult(cleared_trades=cleared_trades, cleared_reviews=cleared_reviews)


@router.post("/api/replay-sessions/{session_id}/clear-trades", response_model=SessionClearTradesResult)
def clear_session_trades(
    session_id: int,
    payload: SessionClearTradesRequest,
    session: Session = Depends(get_session),
) -> SessionClearTradesResult:
    """Commit the settlement receipt, balance change and deletion together."""
    account = account_row(session)
    operation_id = payload.operation_id or str(uuid4())
    prior = session.get(Settlement, operation_id)
    if prior:
        if prior.session_id != session_id or prior.result["request"] != payload.model_dump(mode="json"):
            raise HTTPException(409, "结算编号与原请求不一致")
        return SessionClearTradesResult.model_validate(prior.result["response"])
    replay_session = ensure_replay_session(session_id, session, lock=True)
    instrument = session.get(Instrument, replay_session.instrument_id)
    if not instrument:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found")

    basis = payload.sell_price_basis.strip().lower()
    if basis not in PRICE_BASIS_OPTIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="sell_price_basis must be one of high, low, open, close, mid",
        )

    mark_operation(session, "SETTLE")
    existing_trades = validate_timeline(session_id, session)
    if existing_trades and existing_trades[-1].trade_date > replay_session.current_date:
        raise HTTPException(409, f"存在未来交易，请先推进复盘日至 {existing_trades[-1].trade_date} 或之后再结算")
    position = calculate_fifo_position(existing_trades)

    settled_quantity = Decimal("0")
    settle_price: Decimal | None = None
    settle_fee = Decimal("0")
    settle_date = None

    if position.quantity > 0:
        current_bar = get_current_bar(replay_session, session)
        settle_price = resolve_trade_price(current_bar, basis)
        settled_quantity = position.quantity
        fee_template = session_fee_template(session, replay_session, instrument.asset_type)
        settle_fee = calculate_template_trade_fee(
            "sell",
            settle_price,
            settled_quantity,
            fee_template,
            instrument.asset_type,
        )
        settlement = Trade(
            session_id=replay_session.id,
            instrument_id=replay_session.instrument_id,
            trade_date=replay_session.current_date,
            side="sell",
            quantity=settled_quantity,
            price=settle_price,
            price_rule=f"sell_{basis}",
            fee=settle_fee,
            note="系统结算：清除交易记录前平仓",
            emotion_score=None,
        )
        session.add(settlement)
        session.flush()
        existing_trades.append(settlement)
        settle_date = replay_session.current_date

    net_cash_delta = sum((trade_cash_delta(trade) for trade in existing_trades), Decimal("0"))

    reviews = list(session.exec(select(TradeReview).where(TradeReview.session_id == session_id)).all())
    for review in reviews:
        session.delete(review)

    trades = list(session.exec(select(Trade).where(Trade.session_id == session_id)).all())
    for trade in trades:
        session.delete(trade)

    result = SessionClearTradesResult(
        cleared_trades=len(trades),
        cleared_reviews=len(reviews),
        settled_quantity=float(settled_quantity),
        settle_price=float(settle_price) if settle_price is not None else None,
        settle_fee=float(settle_fee),
        settle_date=settle_date,
        net_cash_delta=float(net_cash_delta),
        instrument_id=replay_session.instrument_id,
        session_id=session_id,
    )
    account.settled_cash += net_cash_delta
    account.initialized = True
    session.add(Settlement(
        operation_id=operation_id, session_id=session_id, amount=net_cash_delta,
        result={"request": payload.model_dump(mode="json"), "response": result.model_dump(mode="json"),
                "symbol": instrument.symbol, "name": replay_session.name},
    ))
    if payload.delete_session:
        session.flush()
        session.delete(replay_session)
    session.commit()
    return result


@router.post("/api/replay-sessions/{session_id}/import", response_model=SessionImportResult)
def import_session_records(
    session_id: int,
    payload: SessionImportRequest,
    session: Session = Depends(get_session),
) -> SessionImportResult:
    if payload.replace and not payload.trades:
        raise HTTPException(400, "部分导出或空文件不能覆盖会话，请使用完整备份")
    ids = set()
    mark_operation(session, "IMPORT")
    for row, item in enumerate(payload.trades, 2):
        if item.side.lower().strip() not in {"买入", "卖出", "buy", "sell"} or len(item.price_rule.strip()) > 24:
            raise HTTPException(400, f"买卖记录第 {row} 行方向或定价规则无效")
        if item.export_id is not None:
            if item.export_id <= 0 or item.export_id in ids:
                raise HTTPException(400, f"买卖记录第 {row} 行成交ID无效或重复")
            ids.add(item.export_id)
        if not valid_quantity(item.quantity) or not (0 < item.price < 10**14 and 0 <= item.fee < 10**14):
            raise HTTPException(400, f"买卖记录第 {row} 行价格、数量或手续费无效")
        if any(v != v.quantize(Decimal("0.0001")) for v in (item.price, item.fee)):
            raise HTTPException(400, f"买卖记录第 {row} 行价格和手续费最多四位小数")
    for row, review in enumerate(payload.reviews, 2):
        if not review.title.strip() or len(review.title) > 128:
            raise HTTPException(400, f"复盘记录第 {row} 行标题无效")
        if any(i is not None and i not in ids for i in (review.start_export_id, review.end_export_id)):
            raise HTTPException(400, f"复盘记录第 {row} 行引用的成交ID不存在")
    account = account_row(session, read_only=True)
    replay_session = ensure_replay_session(session_id, session, lock=True)

    if payload.replace:
        existing_reviews = list(session.exec(select(TradeReview).where(TradeReview.session_id == session_id)).all())
        existing_trades = list(session.exec(select(Trade).where(Trade.session_id == session_id)).all())
        if not payload.full_backup and (existing_trades or existing_reviews):
            raise HTTPException(409, "未标记为完整备份，旧文件请导入空会话")
        for review in existing_reviews:
            session.delete(review)
        for trade in existing_trades:
            session.delete(trade)
        session.flush()

    ordered_trades = sorted(
        payload.trades,
        key=lambda item: (item.trade_date, item.export_id if item.export_id is not None else 0),
    )
    id_map: dict[str, int] = {}
    for item in ordered_trades:
        side = item.side.lower().strip()
        if side in {"买入", "buy"}:
            side = "buy"
        elif side in {"卖出", "sell"}:
            side = "sell"
        else:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"unsupported trade side: {item.side}")
        price_rule = (item.price_rule or "").strip() or f"{side}_import"
        trade = Trade(
            session_id=replay_session.id,
            instrument_id=replay_session.instrument_id,
            trade_date=item.trade_date,
            side=side,
            quantity=item.quantity,
            price=item.price,
            price_rule=price_rule,
            fee=item.fee,
            note=item.note,
            emotion_score=item.emotion_score,
        )
        session.add(trade)
        session.flush()
        if item.export_id is not None:
            id_map[str(item.export_id)] = int(trade.id)

    timeline = validate_timeline(session_id, session, account)
    imported_reviews = 0
    for review_item in payload.reviews:
        title = review_item.title.strip()
        if not title:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="review title is required")
        start_trade_id = map_export_id(id_map, review_item.start_export_id)
        end_trade_id = map_export_id(id_map, review_item.end_export_id)
        if start_trade_id is not None:
            validate_review_trade(session_id, start_trade_id, session)
        if end_trade_id is not None:
            validate_review_trade(session_id, end_trade_id, session)
        review = TradeReview(
            session_id=session_id,
            start_trade_id=start_trade_id,
            end_trade_id=end_trade_id,
            title=title,
            note=review_item.note,
            tags=review_item.tags,
            metrics_snapshot=review_snapshot(session, replay_session, timeline, start_trade_id, end_trade_id,
                                             review_item.metrics_snapshot, importing=True),
        )
        session.add(review)
        imported_reviews += 1

    session.commit()
    return SessionImportResult(
        imported_trades=len(ordered_trades),
        imported_reviews=imported_reviews,
        id_map=id_map,
    )


def map_export_id(id_map: dict[str, int], export_id: int | None) -> int | None:
    if export_id is None:
        return None
    mapped = id_map.get(str(export_id))
    if mapped is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"review references missing trade export_id={export_id}",
        )
    return mapped


@router.get("/api/replay-sessions/{session_id}/trades", response_model=list[TradeRead])
def list_trades(session_id: int, session: Session = Depends(get_session)) -> list[Trade]:
    ensure_replay_session(session_id, session)
    statement = select(Trade).where(Trade.session_id == session_id).order_by(Trade.trade_date, Trade.id)
    return list(session.exec(statement).all())


@router.post("/api/replay-sessions/{session_id}/trades", response_model=TradeRead, status_code=status.HTTP_201_CREATED)
def create_trade(session_id: int, payload: TradeCreate, session: Session = Depends(get_session)) -> Trade:
    account = account_row(session, read_only=True)
    replay_session = ensure_replay_session(session_id, session, lock=True)
    side = payload.side.lower()
    price_rule, basis = normalize_price_rule(side, payload.price_rule)
    if payload.request_id is not None:
        prior = session.exec(select(Trade).where(
            Trade.session_id == session_id, Trade.request_id == payload.request_id
        )).first()
        if prior:
            if (prior.side, prior.quantity, prior.price_rule, prior.note, prior.emotion_score, prior.trade_date) != (
                side, payload.quantity, price_rule, payload.note, payload.emotion_score,
                payload.expected_date or replay_session.current_date,
            ):
                raise HTTPException(409, "下单编号已用于不同交易")
            return prior
        # The session lock serializes this check with undo, import and settlement.
        # A delayed retry must never recreate an order that was already removed.
        if session.get_bind().dialect.name == "postgresql" and session.execute(text("""
            SELECT 1 FROM business_history WHERE entity='trades' AND new_row IS NULL
              AND account_id=:aid AND session_id=:sid AND old_row->>'request_id'=:rid LIMIT 1
        """), dict(aid=replay_session.account_id, sid=session_id, rid=payload.request_id)).first():
            raise HTTPException(409, "该下单编号已撤销或结算，请刷新后重新下单")
    if payload.expected_date is not None and payload.expected_date != replay_session.current_date:
        raise HTTPException(409, "复盘日期已变化，请重新同步后再下单")
    if side not in {"buy", "sell"}:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="side must be buy or sell")
    if not valid_quantity(payload.quantity):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="交易数量必须为正数且最多四位小数")
    if payload.fee < 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="fee must not be negative")

    current_bar = get_current_bar(replay_session, session)
    price = resolve_trade_price(current_bar, basis).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    if price <= 0:
        raise HTTPException(400, "成交价必须大于零")
    instrument = session.get(Instrument, replay_session.instrument_id)
    template = session_fee_template(session, replay_session, instrument.asset_type)
    if payload.expected_template_id is not None and (not template or template.id != payload.expected_template_id):
        raise HTTPException(409, "费率模板尚未同步，请核对后重试")
    fee = calculate_template_trade_fee(side, price, payload.quantity, template, instrument.asset_type)

    trade = Trade(
        session_id=replay_session.id,
        instrument_id=replay_session.instrument_id,
        trade_date=replay_session.current_date,
        side=side,
        quantity=payload.quantity,
        price=price,
        price_rule=price_rule,
        fee=fee,
        request_id=payload.request_id,
        note=payload.note,
        emotion_score=payload.emotion_score,
    )
    session.add(trade)
    timeline = validate_timeline(session_id, session, account)
    if session.get_bind().dialect.name == "postgresql":
        from app.services.risk import enforce
        enforce(session, trade, timeline, account)
    # Already flushed by validate_timeline. Return this exact row even if an undo follows commit.
    session.expunge(trade)
    session.commit()
    return trade


@router.patch("/api/trades/{trade_id}", response_model=TradeRead)
def update_trade(trade_id: int, payload: TradeUpdate, session: Session = Depends(get_session)) -> Trade:
    trade = session.get(Trade, trade_id, with_for_update=True)
    if not trade:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trade not found")

    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(trade, key, value)
    session.add(trade)
    session.flush()
    session.expunge(trade)
    session.commit()
    return trade


@router.delete("/api/replay-sessions/{session_id}/last-trade/{trade_id}", status_code=204)
def undo_last_trade(session_id: int, trade_id: int, expected_date: date, session: Session = Depends(get_session)) -> None:
    account = account_row(session, read_only=True)
    replay = ensure_replay_session(session_id, session, lock=True)
    latest = session.exec(select(Trade).where(Trade.session_id == session_id).order_by(Trade.id.desc()).limit(1)).first()
    if (not latest or latest.id != trade_id or not latest.request_id or
            latest.trade_date != expected_date or replay.current_date != expected_date):
        raise HTTPException(409, "当前交易或复盘日已变化，请刷新后重试")
    for review in session.exec(select(TradeReview).where(TradeReview.session_id == session_id)):
        end = review.metrics_snapshot.get("endDate")
        if (trade_id in (review.start_trade_id, review.end_trade_id) or
                not isinstance(end, str) or end >= expected_date.isoformat()):
            raise HTTPException(409, "已有复盘可能引用本次成交，无法直接撤销")
    mark_operation(session, "UNDO")
    session.delete(latest)
    validate_timeline(session_id, session, account)
    session.commit()


@router.delete("/api/trades/{trade_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_trade(trade_id: int, session: Session = Depends(get_session)) -> None:
    trade = session.get(Trade, trade_id)
    if not trade:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trade not found")
    session_id = trade.session_id
    account = account_row(session, read_only=True)
    ensure_replay_session(session_id, session, lock=True)
    trade = session.get(Trade, trade_id, populate_existing=True, with_for_update=True)
    if not trade:
        raise HTTPException(404, "交易已被删除")
    session.delete(trade)
    validate_timeline(session_id, session, account)
    session.commit()


@router.get("/api/replay-sessions/{session_id}/pnl", response_model=PnlSummaryRead)
def get_session_pnl(session_id: int, session: Session = Depends(get_session)) -> PnlSummaryRead:
    replay_session = ensure_replay_session(session_id, session)
    trades = list_session_trades_until(session_id, replay_session.current_date, session)
    position = calculate_fifo_position(trades)
    current_bar = get_current_bar(replay_session, session)
    floating_close = (Decimal(current_bar.close) - position.avg_cost) * position.quantity if position.quantity > 0 else Decimal("0")
    floating_low = (Decimal(current_bar.low) - position.avg_cost) * position.quantity if position.quantity > 0 else Decimal("0")

    return PnlSummaryRead(
        quantity=float(position.quantity),
        cost=float(position.cost),
        avg_cost=float(position.avg_cost),
        realized=float(position.realized),
        floating_close=float(floating_close),
        floating_low=float(floating_low),
        total=float(position.realized + floating_low),
    )


@router.get("/api/replay-sessions/{session_id}/reviews", response_model=list[TradeReviewRead])
def list_trade_reviews(session_id: int, session: Session = Depends(get_session)) -> list[TradeReview]:
    ensure_replay_session(session_id, session)
    statement = select(TradeReview).where(TradeReview.session_id == session_id).order_by(TradeReview.created_at.desc())
    return list(session.exec(statement).all())


@router.post("/api/replay-sessions/{session_id}/reviews", response_model=TradeReviewRead, status_code=status.HTTP_201_CREATED)
def create_trade_review(session_id: int, payload: TradeReviewCreate, session: Session = Depends(get_session)) -> TradeReview:
    replay = ensure_replay_session(session_id, session, lock=True)
    trades = list_trades(session_id, session)

    review = TradeReview(
        session_id=session_id,
        start_trade_id=payload.start_trade_id,
        end_trade_id=payload.end_trade_id,
        title=payload.title,
        note=payload.note,
        tags=payload.tags,
        metrics_snapshot=review_snapshot(session, replay, trades, payload.start_trade_id, payload.end_trade_id,
                                         payload.metrics_snapshot),
    )
    session.add(review)
    session.commit()
    session.refresh(review)
    return review


def ensure_replay_session(session_id: int, session: Session, *, lock: bool = False) -> ReplaySession:
    replay_session = session.get(ReplaySession, session_id, with_for_update=lock, populate_existing=lock)
    if not replay_session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Replay session not found")
    return replay_session


def mark_operation(session: Session, action: str) -> None:
    if session.get_bind().dialect.name == "postgresql":
        session.execute(text("SELECT set_config('stock_sim.operation', :action, true)"), {"action": action})


def get_current_bar(replay_session: ReplaySession, session: Session) -> KlineDaily:
    statement = (
        select(KlineDaily)
        .where(KlineDaily.instrument_id == replay_session.instrument_id)
        .where(KlineDaily.trade_date == replay_session.current_date)
        .where(KlineDaily.adjust_type == replay_session.adjust_type)
        .order_by(KlineDaily.source_updated_at.desc(), KlineDaily.id.desc())
    )
    bar = session.exec(statement).first()
    if not bar:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="current replay date has no kline data")
    return bar


def list_session_trades_until(session_id: int, trade_date, session: Session) -> list[Trade]:
    statement = (
        select(Trade)
        .where(Trade.session_id == session_id)
        .where(Trade.trade_date <= trade_date)
        .order_by(Trade.trade_date, Trade.id)
    )
    return list(session.exec(statement).all())


def validate_review_trade(session_id: int, trade_id: int | None, session: Session) -> None:
    if trade_id is None:
        return
    trade = session.get(Trade, trade_id)
    if not trade or trade.session_id != session_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="review trade must belong to replay session")
