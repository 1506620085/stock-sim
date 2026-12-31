"""Daily decisions are append-only. No training trade enters the manual replay account."""

from dataclasses import dataclass
from decimal import Decimal

from fastapi import HTTPException
from sqlmodel import Session, select

from app.models import FeeTemplate, TrainingRun
from app.schemas.training import Decision, TrainingDetail, TrainingOptions
from app.services.replay.fees import calculate_template_trade_fee
from app.services.training_pool import draw_window


LOT = 100


def new_run(session: Session, options: TrainingOptions) -> TrainingRun:
    instrument, bars = draw_window(
        session, pool=options.pool, asset_type=options.asset_type, adjust_type=options.adjust_type,
        days=options.days, history=options.history, start_from=options.start_from, start_to=options.start_to,
    )
    template = session.exec(select(FeeTemplate).where(
        FeeTemplate.asset_type == instrument.asset_type, FeeTemplate.is_default.is_(True)
    )).first()
    if not template:
        raise HTTPException(409, "缺少默认费率模板，请先到系统设置中为股票和 ETF 设置默认费率。")
    # Snapshot exact numeric values so that syncing or deleting a symbol cannot alter an ongoing exercise.
    market = {
        "symbol": instrument.symbol,
        "name": instrument.name,
        "template": template.model_dump(mode="json", include={
            "name", "asset_type", "commission_rate", "min_commission", "transfer_rate", "stamp_tax_rate", "config",
        }),
        "bars": [
            {
                "date": bar.trade_date.isoformat(),
                "open": str(bar.open), "high": str(bar.high), "low": str(bar.low),
                "close": str(bar.close), "volume": str(bar.volume),
            }
            for bar in bars
        ],
    }
    return TrainingRun(settings=options.model_dump(mode="json"), market=market)


@dataclass
class Portfolio:
    cash: Decimal
    position: int = 0
    fees: Decimal = Decimal(0)

    def apply(self, side: str, quantity: int, price: Decimal, fee: Decimal) -> None:
        change = quantity if side == "buy" else -quantity
        self.position += change
        self.cash -= price * change + fee
        self.fees += fee

    def equity(self, bar: dict) -> Decimal:
        return self.cash + Decimal(bar["low"]) * self.position


def _portfolio(run: TrainingRun) -> Portfolio:
    account = Portfolio(Decimal(run.settings["starting_cash"]))
    for item in run.decisions:
        account.apply(item["side"], item["quantity"], Decimal(item["price"]), Decimal(item["fee"]))
    return account


def _fee(run: TrainingRun, side: str, price: Decimal, quantity: int) -> Decimal:
    template = FeeTemplate.model_validate(run.market["template"])
    return calculate_template_trade_fee(side, price, Decimal(quantity), template, template.asset_type)


def _max_buy(run: TrainingRun, cash: Decimal, price: Decimal) -> int:
    # The minimum commission and fixed fees prevent simply dividing cash by price.
    lo, hi = 0, min(int(cash / price), 1_000_000_000) // LOT
    template = FeeTemplate.model_validate(run.market["template"])
    while lo < hi:
        mid = (lo + hi + 1) // 2
        size = mid * LOT
        fee = calculate_template_trade_fee("buy", price, Decimal(size), template, template.asset_type)
        if size * price + fee <= cash:
            lo = mid
        else:
            hi = mid - 1
    return lo * LOT


def decide(run: TrainingRun, decision: Decision) -> bool:
    """Return False on an exact retry, without advancing or charging for a second time."""
    if decision.day <= len(run.decisions):
        prior = run.decisions[decision.day - 1]
        if all(prior[key] == value for key, value in decision.model_dump().items()):
            return False
        raise HTTPException(409, "该交易日已提交其他决策，请刷新训练进度。")
    if run.status != "active" or decision.day != len(run.decisions) + 1:
        raise HTTPException(409, "训练进度已变化，请刷新后继续。")

    account = _portfolio(run)
    bar = run.market["bars"][run.settings["history"] + decision.day - 1]
    size = decision.quantity
    side = decision.side
    fee = price = Decimal(0)
    if side in {"buy", "sell"}:
        if size <= 0 or size % LOT:
            raise HTTPException(400, "买卖数量必须是 100 的正整数倍。")
        if side == "sell" and size > account.position:
            raise HTTPException(409, "本局持仓不足，无法卖出该数量。")
        price = Decimal(bar["high" if side == "buy" else "low"])
        fee = _fee(run, side, price, size)
        account.apply(side, size, price, fee)
        if account.cash < 0:
            raise HTTPException(409, "本局可用资金不足，请考虑成交手续费并减少数量。")
    elif size:
        raise HTTPException(400, "观望和提前结束不接受成交数量。")

    entry = dict(**decision.model_dump(), price=str(price), fee=str(fee), equity=str(account.equity(bar)))
    run.decisions = [*run.decisions, entry]
    if decision.day == run.settings["days"]:
        run.status = "finished"
    elif side == "finish":
        run.status = "stopped"
    return True


def training_detail(run: TrainingRun) -> TrainingDetail:
    """Project the visible market slice explicitly, including when reviewing an early stop."""
    settings = run.settings
    active = run.status == "active"
    hidden = settings["blind"] and active
    day = len(run.decisions) + int(active)
    history = settings["history"]
    bars = run.market["bars"][:history + day]
    current = bars[-1]
    first = bars[history]
    account = _portfolio(run)
    equity = account.equity(current)
    initial = Decimal(settings["starting_cash"])
    peak = initial
    drawdown = Decimal(0)
    for value in [Decimal(item["equity"]) for item in run.decisions] + [equity]:
        peak = max(peak, value)
        drawdown = max(drawdown, (peak - value) / peak)
    return TrainingDetail(
        id=run.id, status=run.status, updated_at=run.updated_at, blind=settings["blind"],
        settings=settings, day=day, days=settings["days"],
        name=None if hidden else run.market["name"],
        symbol=None if hidden else run.market["symbol"],
        start_date=None if hidden else first["date"],
        current_date=None if hidden else current["date"],
        starting_cash=settings["starting_cash"], cash=float(account.cash), position=account.position,
        max_buy=_max_buy(run, account.cash, Decimal(current["high"])) if active else 0,
        fees=float(account.fees), equity=float(equity), pnl=float(equity - initial),
        return_pct=float((equity / initial - 1) * 100), drawdown_pct=float(drawdown * 100),
        market_pct=float((Decimal(current["close"]) / Decimal(first["close"]) - 1) * 100),
        trade_count=sum(item["side"] in ("buy", "sell") for item in run.decisions),
        bars=[dict(bar, day=i + 1 - history, date=None if hidden else bar["date"]) for i, bar in enumerate(bars)],
        decisions=run.decisions,
    )
