import json
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

from app.models import Trade
from app.services.replay.pnl import calculate_fifo


class FifoParityTests(unittest.TestCase):
    def test_shared_cases(self):
        cases = json.loads(Path(__file__).with_name("fifo_cases.json").read_text(), parse_float=Decimal)
        for case in cases:
            with self.subTest(case=case["label"]):
                trades = [Trade(id=i, session_id=1, instrument_id=1, trade_date=date(2025, 1, 6),
                                side=side, quantity=quantity, price=price, fee=fee, price_rule="close")
                          for i, side, quantity, price, fee in case["rows"]]
                pos, closed = calculate_fifo(trades)
                self.assertEqual([pos.quantity, pos.cost, pos.realized], case["expected"])
                self.assertEqual(sum(item.pnl for item in closed), pos.realized)

    def test_risk_keeps_intermediate_peaks_and_resets_when_flat(self):
        rows = [("buy", 100, 10), ("sell", 50, 21), ("buy", 100, 20),
                ("sell", 150, 15), ("buy", 10, 8)]
        trades = [Trade(id=i, trade_date=date(2025, 1, 6 + i), side=side,
                        quantity=q, price=p, fee=2) for i, (side, q, p) in enumerate(rows)]
        costs = []
        calculate_fifo(trades, buy_costs=costs)
        self.assertEqual([cost for _, cost in costs], [1002, 2503, 82])
        for day, cost in costs:
            self.assertEqual(cost, calculate_fifo([t for t in trades if t.trade_date <= day])[0].cost)
