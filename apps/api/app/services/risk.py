from decimal import Decimal
from fastapi import HTTPException
from sqlalchemy import text

from app.services.replay.pnl import calculate_fifo


def enforce(session, trade, timeline, account):
    plan = session.execute(text("SELECT * FROM risk_plans WHERE session_id=:sid"),
                           {"sid": trade.session_id}).mappings().first()
    if not plan:
        return
    if trade.side == "buy":
        base = account.starting_cash + account.settled_cash + account.reset_offset
        if plan["max_position"]:
            limit = base * plan["max_position"] / Decimal(100)
            # A backdated order can breach the cap on a later buy, even if flat at the end.
            buy_costs = []
            calculate_fifo(timeline, buy_costs=buy_costs)
            if any(cost > limit for day, cost in buy_costs if day >= trade.trade_date):
                raise HTTPException(409, "本单会使当前或后续持仓成本超过仓位上限，请减少数量。")
        stop = plan["stop"]
        if stop and trade.price <= stop:
            raise HTTPException(409, "买入价已触及止损线，请核对交易计划。")
        if plan["max_loss"] and (trade.price - stop) * trade.quantity + trade.fee > plan["max_loss"]:
            raise HTTPException(409, "按止损价估算的单笔损失超过限额，请减少数量。")
    session.execute(text("INSERT INTO trade_marks(trade_id,rule_id) VALUES(:id,:rule)"),
                    {"id": trade.id, "rule": plan["rule_id"]})
