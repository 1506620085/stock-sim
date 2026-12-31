from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlmodel import Field, SQLModel


class InstrumentCreate(SQLModel):
    code: str
    exchange: str
    symbol: str
    name: str
    asset_type: str
    list_date: date | None = None
    is_active: bool = True


class InstrumentUpdate(SQLModel):
    code: str | None = None
    exchange: str | None = None
    symbol: str | None = None
    name: str | None = None
    asset_type: str | None = None
    list_date: date | None = None
    is_active: bool | None = None


class InstrumentRead(InstrumentCreate):
    id: int
    created_at: datetime
    updated_at: datetime


class InstrumentSearchRead(InstrumentCreate):
    id: int | None = None
    source: str = "database"


class KlineDailyRead(SQLModel):
    id: int
    instrument_id: int
    trade_date: date
    open: float
    high: float
    low: float
    close: float
    volume: float
    amount: float | None = None
    turnover_rate: float | None = None
    adjust_type: str
    source: str
    source_updated_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class KlineSyncResult(SQLModel):
    instrument_id: int
    symbol: str
    adjust_type: str
    source: str
    rows_fetched: int
    rows_written: int
    latest_trade_date: date | None = None
    synced_at: datetime


class WatchlistItemCreate(SQLModel):
    instrument_id: int
    sort_order: int = 0


class WatchlistItemRead(WatchlistItemCreate):
    id: int
    created_at: datetime


class ReplaySessionCreate(SQLModel):
    instrument_id: int
    group_name: str = Field(default="", max_length=40)
    name: str
    start_date: date
    current_date: date
    hide_future: bool = True
    adjust_type: str = "qfq"
    indicator_config: dict[str, Any] = Field(default_factory=dict)
    fee_template_id: int | None = None


class ReplaySessionUpdate(SQLModel):
    archived: bool | None = None
    group_name: str | None = Field(default=None, max_length=40)
    name: str | None = None
    current_date: date | None = None
    hide_future: bool | None = None
    adjust_type: str | None = None
    indicator_config: dict[str, Any] | None = None
    fee_template_id: int | None = None


class ReplaySessionRead(ReplaySessionCreate):
    archived: bool
    id: int
    created_at: datetime
    updated_at: datetime


class TradeCreate(SQLModel):
    request_id: str | None = Field(default=None, min_length=1, max_length=64)
    expected_template_id: int | None = None
    expected_date: date | None = None
    side: str
    quantity: Decimal
    fee: Decimal = Decimal("0")
    note: str | None = None
    emotion_score: int | None = None
    # 可选：buy_high / buy_mid / sell_low 等；缺省则买高卖低
    price_rule: str | None = None


class TradeUpdate(SQLModel):
    note: str | None = None
    emotion_score: int | None = None


class TradeRead(SQLModel):
    id: int
    session_id: int
    instrument_id: int
    trade_date: date
    side: str
    quantity: float
    price: float
    price_rule: str
    fee: float
    note: str | None = None
    emotion_score: int | None = None
    created_at: datetime


class AccountResetRequest(SQLModel):
    clear_trades: bool = False
    starting_cash: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)


class AccountResetResult(SQLModel):
    cleared_trades: int = 0
    cleared_reviews: int = 0


class SessionClearTradesRequest(SQLModel):
    """清除指定复盘会话交易记录；卖出结算使用客户端复盘卖出成交价基准。"""

    sell_price_basis: str = "low"
    operation_id: str | None = Field(default=None, min_length=1, max_length=64)
    delete_session: bool = False


class SessionClearTradesResult(SQLModel):
    cleared_trades: int = 0
    cleared_reviews: int = 0
    settled_quantity: float = 0
    settle_price: float | None = None
    settle_fee: float = 0
    settle_date: date | None = None
    net_cash_delta: float = 0
    instrument_id: int
    session_id: int


class PnlSummaryRead(SQLModel):
    quantity: float
    cost: float
    avg_cost: float
    realized: float
    floating_close: float
    floating_low: float
    total: float


class FeeTemplateCreate(SQLModel):
    name: str
    asset_type: str
    commission_rate: Decimal
    min_commission: Decimal = Decimal("0")
    stamp_tax_rate: Decimal = Decimal("0")
    transfer_rate: Decimal = Decimal("0")
    config: dict[str, Any] = Field(default_factory=dict)


class FeeTemplateUpdate(SQLModel):
    name: str | None = None
    asset_type: str | None = None
    commission_rate: Decimal | None = None
    min_commission: Decimal | None = None
    stamp_tax_rate: Decimal | None = None
    transfer_rate: Decimal | None = None
    config: dict[str, Any] | None = None


class FeeTemplateRead(SQLModel):
    id: int
    name: str
    asset_type: str
    commission_rate: float
    min_commission: float
    stamp_tax_rate: float
    transfer_rate: float
    config: dict[str, Any]
    is_default: bool
    created_at: datetime
    updated_at: datetime


class TradeReviewCreate(SQLModel):
    start_trade_id: int | None = None
    end_trade_id: int | None = None
    title: str
    note: str | None = None
    tags: list[str] = Field(default_factory=list)
    metrics_snapshot: dict[str, Any] = Field(default_factory=dict)


class TradeReviewRead(TradeReviewCreate):
    id: int
    session_id: int
    created_at: datetime
    updated_at: datetime


class TradeImportItem(SQLModel):
    export_id: int | None = None
    trade_date: date
    side: str
    quantity: Decimal
    price: Decimal
    price_rule: str = "import"
    fee: Decimal = Decimal("0")
    note: str | None = None
    emotion_score: int | None = None


class ReviewImportItem(SQLModel):
    title: str
    note: str | None = None
    tags: list[str] = Field(default_factory=list)
    metrics_snapshot: dict[str, Any] = Field(default_factory=dict)
    start_export_id: int | None = None
    end_export_id: int | None = None


class SessionImportRequest(SQLModel):
    full_backup: bool = False
    replace: bool = True
    trades: list[TradeImportItem] = Field(default_factory=list)
    reviews: list[ReviewImportItem] = Field(default_factory=list)


class SessionImportResult(SQLModel):
    imported_trades: int = 0
    imported_reviews: int = 0
    id_map: dict[str, int] = Field(default_factory=dict)


class StatsSummaryRead(SQLModel):
    total_sessions: int
    total_trades: int
    buy_count: int
    sell_count: int
    win_rate: float
    realized_pnl: float
    average_profit: float
    average_loss: float
    profit_loss_ratio: float
    review_count: int
    calendar: list[dict[str, Any]]
    tag_stats: list[dict[str, Any]]
    recent_reviews: list[TradeReviewRead]
    journal_entry_count: int = 0
    journal_emotion_avg: float | None = None
    journal_rule_ref_count: int = 0
    journal_tag_stats: list[dict[str, Any]] = Field(default_factory=list)
    recent_journal_entries: list[dict[str, Any]] = Field(default_factory=list)
    # 盈亏概览扩展指标
    operation_count: int = 0
    trade_day_span: int = 0
    win_count: int = 0
    max_profit_rate: float = 0
    max_loss_rate: float = 0
    # 持仓期盯市权益偏移曲线（现金从 0 起）；前端加初始资产后算最大回撤
    mtm_equity_curve: list[float] = Field(default_factory=list)


class DataQualityRead(SQLModel):
    instrument_id: int
    symbol: str
    name: str
    adjust_type: str
    source: str
    total_rows: int
    first_trade_date: date | None = None
    latest_trade_date: date | None = None
    last_synced_at: datetime | None = None
    missing_weekdays: list[date] = Field(default_factory=list)
    possible_suspended_dates: list[date] = Field(default_factory=list)


class JournalEntryCreate(SQLModel):
    entry_date: date
    side: str
    reason: str = ""
    symbol_code: str | None = None
    symbol_name: str | None = None
    price: Decimal | None = None
    quantity: Decimal | None = None
    plan_note: str | None = None
    emotion_score: int | None = None
    emotion_note: str | None = None
    result_note: str | None = None
    tags: list[str] = Field(default_factory=list)
    rule_ids: list[int] = Field(default_factory=list)


class JournalEntryUpdate(SQLModel):
    entry_date: date | None = None
    side: str | None = None
    reason: str | None = None
    symbol_code: str | None = None
    symbol_name: str | None = None
    price: Decimal | None = None
    quantity: Decimal | None = None
    plan_note: str | None = None
    emotion_score: int | None = None
    emotion_note: str | None = None
    result_note: str | None = None
    tags: list[str] | None = None
    rule_ids: list[int] | None = None


class JournalEntryRead(SQLModel):
    id: int
    entry_date: date
    side: str
    symbol_code: str | None = None
    symbol_name: str | None = None
    price: float | None = None
    quantity: float | None = None
    reason: str
    plan_note: str | None = None
    emotion_score: int | None = None
    emotion_note: str | None = None
    result_note: str | None = None
    tags: list[str]
    rule_ids: list[int]
    created_at: datetime
    updated_at: datetime


class TradingRuleCreate(SQLModel):
    title: str
    body: str = ""
    category: str = "other"
    status: str = "active"
    tags: list[str] = Field(default_factory=list)
    parent_id: int | None = None
    node_type: str = "doc"
    sort_order: int | None = None


class TradingRuleUpdate(SQLModel):
    title: str | None = None
    body: str | None = None
    category: str | None = None
    status: str | None = None
    tags: list[str] | None = None
    parent_id: int | None = None
    node_type: str | None = None
    sort_order: int | None = None


class TradingRuleRead(SQLModel):
    id: int
    title: str
    body: str
    category: str
    status: str
    tags: list[str]
    parent_id: int | None = None
    node_type: str = "doc"
    sort_order: int = 0
    created_at: datetime
    updated_at: datetime


class TradingRuleReorderItem(SQLModel):
    id: int
    parent_id: int | None = None
    sort_order: int


class TradingRuleReorderRequest(SQLModel):
    items: list[TradingRuleReorderItem]


class JournalPeriodSummaryRead(SQLModel):
    start_date: date
    end_date: date
    entry_count: int
    side_stats: list[dict[str, Any]]
    tag_stats: list[dict[str, Any]]
    emotion_avg: float | None = None
    emotion_count: int
    rule_ref_count: int
    entries: list[JournalEntryRead]


class StorageUploadRead(SQLModel):
    key: str
    url: str
    bucket: str
    content_type: str | None = None
    size: int | None = None
