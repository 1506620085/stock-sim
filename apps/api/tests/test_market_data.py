import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pandas as pd

from app.services.market_data import akshare_provider as provider
from app.services.market_data.sync import sync_daily_bars


class EtfTests(unittest.TestCase):
    def test_catalog_fallback_normalizes_exchange_prefix(self):
        from app.routers.market_ops import catalog_rows
        self.source.fund_etf_spot_em.side_effect = OSError("offline")
        self.source.fund_etf_category_sina.return_value = pd.DataFrame([
            {"代码":"sz159998","名称":"ETF"}, {"代码":"159998","名称":"ETF"},
            {"代码":"sh510050","名称":"50ETF"}, {"代码":"--","名称":"invalid"}])
        result = catalog_rows(self.source,"etf")
        self.assertEqual([row["symbol"] for row in result], ["159998.SZ","510050.SH"])

    def setUp(self):
        self.source = Mock()
        self.frame = pd.DataFrame([dict(date="2025-01-06", open=10, high=12, low=9,
                                        close=11, volume=100, turnover_rate=1)])
        self.source.fund_etf_hist_sina.return_value = self.frame
        loader = patch.object(provider, "_load_akshare", return_value=self.source)
        loader.start()
        self.addCleanup(loader.stop)

    def test_adjusted_failure_never_overwrites_history(self):
        session = Mock()
        etf = SimpleNamespace(id=1, symbol="510050.SH", asset_type="etf")
        for adjust in ("qfq", "hfq"):
            for failure in (None, ValueError("unavailable")):
                with self.subTest(adjust=adjust, failure=failure):
                    self.source.fund_etf_hist_em.return_value = pd.DataFrame()
                    self.source.fund_etf_hist_em.side_effect = failure
                    with self.assertRaisesRegex(provider.MarketDataError, "保留原有数据"):
                        sync_daily_bars(session, etf, None, date(2025, 1, 6), adjust)
        self.source.fund_etf_hist_sina.assert_not_called()
        session.exec.assert_not_called()
        session.commit.assert_not_called()

    def test_raw_fallback_and_adjusted_primary(self):
        self.source.fund_etf_hist_em.return_value = pd.DataFrame()
        self.assertEqual(provider.fetch_daily_bars("510050.SH", "etf", None, None, "none")[0].close, 11)
        self.source.fund_etf_hist_sina.assert_called_once_with(symbol="sh510050")
        self.source.fund_etf_hist_em.return_value = self.frame.assign(close=10)
        self.assertEqual(provider.fetch_daily_bars("510050.SH", "etf", None, None, "qfq")[0].close, 10)
        self.assertEqual(self.source.fund_etf_hist_em.call_args.kwargs["adjust"], "qfq")
        self.assertEqual(self.source.fund_etf_hist_sina.call_count, 1)
