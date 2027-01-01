import { resolveBarPrice, type ReplayPriceBasis } from "../settings/api";
import type { KLineBar, TradeRecord } from "./types";

export function calculatePosition(
  trades: TradeRecord[],
  currentBar?: KLineBar,
  replayBars: KLineBar[] = [],
  sellPriceBasis: ReplayPriceBasis = "low",
) {
  const lots: Array<{ quantity: number; unitCost: number; buyIndex: number }> = [];
  let head = 0;
  let realized = 0;

  for (const trade of [...trades].sort((a, b) => a.index - b.index)) {
    if (trade.side === "buy") {
      lots.push({
        quantity: trade.quantity,
        unitCost: (trade.price * trade.quantity + trade.fee) / trade.quantity,
        buyIndex: trade.index,
      });
    } else {
      let remaining = trade.quantity;
      let consumedCost = 0;
      while (remaining > 0 && head < lots.length) {
        const lot = lots[head];
        const matched = Math.min(lot.quantity, remaining);
        consumedCost += matched * lot.unitCost;
        lot.quantity -= matched;
        remaining -= matched;
        if (lot.quantity <= 0) head++;
      }
      const soldQuantity = trade.quantity - remaining;
      if (soldQuantity > 0) realized += trade.price * soldQuantity - trade.fee - consumedCost;
    }
  }

  const quantity = lots.reduce((sum, lot) => sum + lot.quantity, 0);
  const cost = lots.reduce((sum, lot) => sum + lot.quantity * lot.unitCost, 0);
  const avgCost = quantity > 0 ? cost / quantity : 0;
  const markPrice = currentBar ? resolveBarPrice(currentBar, sellPriceBasis) : 0;
  const floating = currentBar && quantity > 0 ? (markPrice - avgCost) * quantity : 0;
  // 压力口径：按卖出成交价规则对持仓期逐日估值，取最差一日
  const firstOpenIndex = lots[head]?.buyIndex ?? replayBars.length;
  let worstRow: { bar: KLineBar; mark: number } | undefined;
  let currentMark: number | undefined;
  let lastMark: number | undefined;
  let maxAbs = 1;
  const points: Array<{ date: string; pnl: number }> = [];
  for (let i = firstOpenIndex; i >= 0 && i < replayBars.length; i++) {
    const bar = replayBars[i];
    const mark = resolveBarPrice(bar, sellPriceBasis);
    lastMark = mark;
    if (bar.date === currentBar?.date) currentMark ??= mark;
    if (!worstRow || mark < worstRow.mark) worstRow = { bar, mark };
    const pnl = (mark - avgCost) * quantity;
    maxAbs = Math.max(maxAbs, Math.abs(pnl));
    // 曲线只展示最近 48 个点，比例仍使用整个持仓期的极值。
    if (i >= replayBars.length - 48 && avgCost > 0) points.push({ date: bar.date, pnl });
  }
  const lowPnlCurve = points.map(point => ({ ...point, ratio: point.pnl / maxAbs }));
  const valuation = currentMark ?? lastMark;
  const floatingLow = valuation === undefined ? floating : (valuation - avgCost) * quantity;
  const maxFloatingLoss = worstRow ? (worstRow.mark - avgCost) * quantity : 0;
  const pressurePercent = cost > 0 && maxFloatingLoss < 0 ? Math.min(100, (Math.abs(maxFloatingLoss) / cost) * 100) : 0;

  return {
    quantity,
    cost,
    avgCost,
    realized,
    floating,
    floatingLow,
    maxFloatingLoss,
    worstLowDate: worstRow?.bar.date,
    worstLowPrice: worstRow?.mark,
    pressurePercent,
    lowPnlCurve,
    sellPriceBasis,
    total: realized + floating,
  };
}
