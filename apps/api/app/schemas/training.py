from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, PositiveInt


class TrainingOptions(BaseModel):
    pool: Literal["all", "watchlist", "market"] = "all"
    scene: Literal["any","bull","bear","flat","volatile","quiet","breakout","pullback","stop"] = "any"
    asset_type: Literal["all", "stock", "etf"] = "all"
    adjust_type: Literal["qfq", "hfq", "none"] = "qfq"
    blind: bool = True
    days: Literal[10, 20, 40, 60] = 20
    history: Literal[20, 60, 120] = 60
    starting_cash: int = Field(default=100000, ge=1000, le=100000000)
    start_from: date | None = None
    start_to: date | None = None


class Decision(BaseModel):
    day: PositiveInt
    side: Literal["buy", "sell", "hold", "finish"]
    quantity: int = Field(default=0, ge=0, le=1_000_000_000, strict=True)
    note: str = Field(default="", max_length=500)


class DecisionRead(Decision):
    price: float
    fee: float
    equity: float


class TrainingBar(BaseModel):
    day: int
    date: date | None
    open: float
    high: float
    low: float
    close: float
    volume: float


class TrainingSummary(BaseModel):
    id: int
    updated_at: datetime
    status: Literal["active", "finished", "stopped"]
    blind: bool
    day: int
    days: int
    name: str | None
    symbol: str | None
    start_date: date | None
    current_date: date | None
    starting_cash: int
    equity: float
    pnl: float
    return_pct: float
    drawdown_pct: float
    market_pct: float
    trade_count: int


class TrainingDetail(TrainingSummary):
    settings: TrainingOptions
    cash: float
    position: int
    max_buy: int
    fees: float
    bars: list[TrainingBar]
    decisions: list[DecisionRead]


class TrainingList(BaseModel):
    active: TrainingSummary | None
    history: list[TrainingSummary]
    next_cursor: int | None
