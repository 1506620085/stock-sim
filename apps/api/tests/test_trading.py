"""Run from apps/api with python -m unittest discover -s tests."""
import unittest
from datetime import date
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import BigInteger, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlmodel import SQLModel, Session, create_engine, select

from app.models.core import Instrument, KlineDaily, ReplaySession, SimulationAccount, Settlement, Trade
from app.routers.stats import get_stats_summary
from app.routers.trades import (
    LegacyBalance, clear_session_trades, create_trade, delete_trade, get_account, import_legacy_balance,
    import_session_records, reset_account,
)
from app.schemas import AccountResetRequest, SessionClearTradesRequest, SessionImportRequest, TradeCreate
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
            payload = SessionImportRequest(replace=replace, trades=[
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
