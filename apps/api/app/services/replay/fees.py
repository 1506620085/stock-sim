from decimal import Decimal, ROUND_HALF_UP

from app.models import FeeTemplate


def calculate_template_trade_fee(side: str, price: Decimal, quantity: Decimal, template: FeeTemplate | None, asset_type: str) -> Decimal:
    if template is None or quantity <= 0 or price <= 0:
        return Decimal("0")
    amount = price * quantity
    config = template.config or {}
    mode = str(config.get("commissionMode") or "rate")
    if mode == "fixed":
        commission = Decimal(str(config.get("fixedCommission") or 0))
    else:
        commission = amount * Decimal(template.commission_rate) / Decimal("100")
        commission = max(commission, Decimal(template.min_commission))
    transfer_fee = amount * Decimal(template.transfer_rate) / Decimal("100")
    stamp_tax = (
        amount * Decimal(template.stamp_tax_rate) / Decimal("100")
        if side == "sell" and asset_type == "stock"
        else Decimal("0")
    )
    return (commission + transfer_fee + stamp_tax).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
