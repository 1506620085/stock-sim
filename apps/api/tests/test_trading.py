"""Run from apps/api with python -m unittest discover -s tests."""
import unittest
from datetime import date
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import BigInteger, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlmodel import SQLModel, Session, create_engine, select

from app.models.core import FeeTemplate, Instrument, KlineDaily, ReplaySession, SimulationAccount, Settlement, Trade
from app.routers.stats import get_stats_summary
from app.routers.trades import (
    LegacyBalance, clear_session_trades, create_trade, create_trade_review, delete_trade, get_account, import_legacy_balance,
    import_session_records, reset_account,
)
from app.schemas import AccountResetRequest, SessionClearTradesRequest, SessionImportRequest, TradeCreate, TradeReviewCreate
from app.services.replay.pnl import calculate_fifo_position, calculate_closed_trade_details


@compiles(BigInteger, "sqlite")
def compile_integer(*args, **kwargs):
    return "INTEGER"


@compiles(JSONB, "sqlite")
def compile_json(*args, **kwargs):
    return "JSON"


D1, D2, D3 = [date(2025, 1, d) for d in (6, 7, 8)]


class TradingTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda db, _: db.execute("PRAGMA foreign_keys=ON"))
        SQLModel.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.addCleanup(self.db.close)
        self.db.add(SimulationAccount(id=1))
        self.db.add(Instrument(id=1, code="TEST", exchange="SH", symbol="TEST.SH", name="Test", asset_type="stock"))
        self.db.commit()
        for day, price in [(D1, 10), (D2, 11), (D3, 12)]:
            self.db.add(KlineDaily(instrument_id=1, trade_date=day, open=price, high=price,
                                  low=price, close=price, volume=100))
        for sid in [1, 2]:
            self.db.add(ReplaySession(id=sid, instrument_id=1, name=str(sid), start_date=D1, current_date=D1))
        self.db.commit()

    def trade(self, day, side, sid=1, quantity=100):
        self.db.get(ReplaySession, sid).current_date = day
        self.db.commit()
        return create_trade(sid, TradeCreate(side=side, quantity=quantity, expected_date=day), self.db)

    def test_backdated_buy_cannot_overdraw_future_cash(self):
        self.trade(D3, "buy", quantity=8000)
        with self.assertRaises(HTTPException) as error:
            self.trade(D1, "buy", quantity=500)
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.db.exec(select(Trade)).one().trade_date, D3)

    def test_fee_and_request_identity(self):
        self.db.add(FeeTemplate(name="fee", asset_type="stock", is_default=True, commission_rate=0,
                                min_commission=5, stamp_tax_rate=Decimal("0.05")))
        self.db.commit()
        request = TradeCreate(request_id="r1", side="buy", quantity=100, fee=999)
        first = create_trade(1, request, self.db)
        self.assertEqual(first.fee, 5)
        self.assertEqual(create_trade(1, request, self.db).id, first.id)
        with self.assertRaises(HTTPException):
            create_trade(1, request.model_copy(update={"quantity": 200}), self.db)
        self.assertEqual(self.trade(D2, "sell").fee, Decimal("5.55"))
        self.assertEqual(len(self.db.exec(select(Trade)).all()), 2)

    def test_import_protection(self):
        self.trade(D1, "buy")
        row = dict(side="buy", trade_date=D2, quantity=100, price=11, export_id=2)
        for full, items in [(False, [row]), (True, [row, row]), (True, [dict(row, price=0)]),
                            (True, [dict(row, quantity=10000)])]:
            with self.assertRaises(HTTPException):
                import_session_records(1, SessionImportRequest(full_backup=full, trades=items), self.db)
            self.assertEqual(self.db.exec(select(Trade)).one().trade_date, D1)

    def test_review_recomputes_opening_cost_and_mark(self):
        self.trade(D1, "buy")
        sale = self.trade(D2, "sell", quantity=50)
        self.db.get(ReplaySession, 1).current_date = D3
        self.db.commit()
        request = TradeReviewCreate(title="test", start_trade_id=sale.id, metrics_snapshot={"pnl": 999})
        metrics = create_trade_review(1, request, self.db).metrics_snapshot
        self.assertEqual((metrics["openingCost"], metrics["closingValue"], metrics["pnl"]), (1000, 600, 150))
        self.assertEqual(metrics["pnlRate"], 15)

    def test_rewind_and_delete(self):
        buy_id = self.trade(D1, "buy").id
        self.trade(D3, "sell")
        with self.assertRaises(HTTPException) as error:
            self.trade(D2, "sell")
        self.assertEqual(error.exception.status_code, 409)
        with self.assertRaises(HTTPException):
            delete_trade(buy_id, self.db)
        summary = get_stats_summary(self.db, "low")
        self.assertEqual((summary.realized_pnl, summary.total_trades, summary.operation_count), (200, 2, 1))

    def test_import_rechecks_merged_timeline(self):
        self.trade(D2, "buy")
        for replace in [False, True]:
            payload = SessionImportRequest(replace=replace, full_backup=True, trades=[
                dict(side="sell", trade_date=D1, quantity=100, price=10)
            ])
            with self.assertRaises(HTTPException):
                import_session_records(1, payload, self.db)
            self.assertEqual(self.db.exec(select(Trade)).one().trade_date, D2)

    def test_separate_sessions_and_reset(self):
        self.trade(D1, "buy")
        self.trade(D2, "buy", 2)
        self.trade(D3, "sell", 2)
        self.assertEqual(get_account(self.db)["realized"], 100)
        self.assertEqual(get_stats_summary(self.db, "low").realized_pnl, 100)
        reset_account(AccountResetRequest(starting_cash=50000), self.db)
        account = get_account(self.db)
        self.assertEqual((account["starting_cash"], account["retained_pnl"], account["reset_offset"]),
                         (50000, 100, -100))
        reset_account(AccountResetRequest(starting_cash=70000, clear_trades=True), self.db)
        self.assertEqual(get_account(self.db)["realized"], 0)
        self.assertEqual(get_account(self.db)["retained_pnl"], 0)

    def test_settlement_survives_session_delete_and_retry(self):
        self.trade(D1, "buy")
        self.db.get(ReplaySession, 1).current_date = D3
        self.db.commit()
        request = SessionClearTradesRequest(operation_id="clear-1", delete_session=True)
        result = clear_session_trades(1, request, self.db)
        self.assertEqual(result.net_cash_delta, 200)
        self.db.close()
        with Session(self.engine) as fresh:
            self.assertIsNone(fresh.get(ReplaySession, 1))
            self.assertEqual(clear_session_trades(1, request, fresh), result)
            self.assertEqual(get_account(fresh)["settled_cash"], 200)
            self.assertEqual(fresh.exec(select(Settlement)).one().amount, Decimal(200))
            with self.assertRaises(HTTPException):
                clear_session_trades(2, request, fresh)

    def test_reject_stale_date_and_future_settlement(self):
        self.trade(D2, "buy")
        with self.assertRaises(HTTPException):
            create_trade(1, TradeCreate(side="buy", quantity=100, expected_date=D3), self.db)
        self.db.get(ReplaySession, 1).current_date = D1
        self.db.commit()
        with self.assertRaises(HTTPException):
            clear_session_trades(1, SessionClearTradesRequest(), self.db)
        self.assertEqual(self.db.exec(select(Trade)).one().trade_date, D2)

    def test_receipt_failure_rolls_back_sale_deletion_and_balance(self):
        self.trade(D1, "buy")
        self.db.get(ReplaySession, 1).current_date = D2
        self.db.commit()

        def fail_receipt(connection, cursor, statement, parameters, context, many):
            if statement.startswith("INSERT INTO settlements"):
                raise RuntimeError("simulated write failure")

        event.listen(self.engine, "before_cursor_execute", fail_receipt)
        with self.assertRaises(RuntimeError):
            clear_session_trades(1, SessionClearTradesRequest(operation_id="failed"), self.db)
        self.db.rollback()
        self.assertEqual(self.db.exec(select(Trade)).one().side, "buy")
        self.assertEqual(get_account(self.db)["settled_cash"], 0)
        self.assertIsNone(self.db.get(Settlement, "failed"))

    def test_same_day_partial_sales_and_retries(self):
        self.trade(D1, "buy", quantity=200)
        self.trade(D1, "sell")
        self.trade(D2, "sell")
        req = SessionClearTradesRequest(operation_id="round-one")
        result = clear_session_trades(1, req, self.db)
        self.assertEqual(result.net_cash_delta, 100)
        self.trade(D3, "buy")
        self.assertEqual(clear_session_trades(1, req, self.db), result)
        self.assertEqual(self.db.exec(select(Trade)).one().trade_date, D3)
        self.assertEqual(get_account(self.db)["settled_cash"], 100)

    def test_legacy_import_once(self):
        data = LegacyBalance(starting_cash=80000, settled_cash=500, retained_pnl=60, reset_offset=-60)
        import_legacy_balance(data, self.db)
        with self.assertRaises(HTTPException):
            import_legacy_balance(data, self.db)
        self.assertEqual(get_account(self.db)["settled_cash"], 500)

    def test_unmatched_legacy_sells_do_not_inflate_pnl(self):
        buy = self.trade(D1, "buy")
        bad_sell = Trade(id=2, side="sell", quantity=200, price=11, trade_date=D2, fee=0)
        trades = [buy, bad_sell]
        self.assertEqual(calculate_fifo_position(trades).realized, 100)
        self.assertEqual(calculate_closed_trade_details(trades)[0].pnl, 100)
