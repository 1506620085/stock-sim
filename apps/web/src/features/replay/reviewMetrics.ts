import type { KLineBar, TradeRecord, TradeReview } from "./types";

export function sessionTrades(trades: TradeRecord[], sessionId?: number) {
  return sessionId == null ? [] : trades.filter((trade) => trade.sessionId === sessionId);
}

export function reviewsThrough(reviews: TradeReview[], trades: TradeRecord[], date?: string) {
  if (!date) return [];
  const ids = new Set(trades.filter(t => t.date <= date).map(t => Number(t.id)));
  return reviews.filter(review => {
    if (review.startTradeId != null && !ids.has(review.startTradeId)) return false;
    if (review.endTradeId != null && !ids.has(review.endTradeId)) return false;
    const { startDate, endDate } = review.metricsSnapshot;
    if (typeof startDate === "string" && startDate > date) return false;
    return typeof endDate === "string" && endDate ? endDate <= date : review.endTradeId != null;
  });
}

/** Carry FIFO book cost into the range and value remaining shares on the last visible day. */
export function calculateReviewMetrics(
  trades: TradeRecord[],
  bars: KLineBar[],
  startId: number | null,
  endId: number | null,
  mark: (bar: KLineBar) => number,
) {
  const ordered = [...trades].sort((a, b) => a.date.localeCompare(b.date) || Number(a.id) - Number(b.id));
  const start = startId == null ? 0 : ordered.findIndex(t => Number(t.id) === startId);
  const end = endId == null ? ordered.length - 1 : ordered.findIndex(t => Number(t.id) === endId);
  const endIndex = endId == null ? bars.length - 1 : ordered[end]?.index;
  let valid = start >= 0 && end >= start && !!bars[endIndex];
  const lots: { quantity: number; unit: number }[] = [];
  let quantity = 0, cost = 0, invested = 0, proceeds = 0, fee = 0, maxFloatingLoss = 0;

  function apply(t: TradeRecord) {
    const amount = t.quantity * t.price;
    if (t.side === "buy") {
      lots.push({ quantity: t.quantity, unit: (amount + t.fee) / t.quantity });
      cost += amount + t.fee;
      quantity += t.quantity;
    } else {
      let remaining = t.quantity;
      while (remaining > 0 && lots.length) {
        const lot = lots[0];
        const matched = Math.min(remaining, lot.quantity);
        cost -= matched * lot.unit;
        quantity -= matched;
        lot.quantity -= matched;
        remaining -= matched;
        if (!lot.quantity) lots.shift();
      }
      if (remaining > 0) valid = false;
      if (!lots.length) cost = 0;
    }
  }

  for (let i = 0; i < start; i++) apply(ordered[i]);
  const openingCost = cost;
  let cursor = start;
  if (valid) {
    for (let i = ordered[start].index; i <= endIndex; i++) {
      while (cursor <= end && ordered[cursor].index === i) {
        const t = ordered[cursor++];
        if (t.side === "buy") invested += t.price * t.quantity + t.fee;
        else proceeds += t.price * t.quantity - t.fee;
        fee += t.fee;
        apply(t);
      }
      if (!bars[i]) { valid = false; break; }
      maxFloatingLoss = Math.min(maxFloatingLoss, mark(bars[i]) * quantity - cost);
    }
    valid = valid && cursor === end + 1;
  }
  const closingValue = valid ? quantity * mark(bars[endIndex]) : 0;
  const basis = openingCost + invested;
  const pnl = valid ? proceeds + closingValue - basis : 0;
  return {
    version: 2, valid, invested, openingCost, closingValue, proceeds, fee, pnl,
    pnlRate: basis > 0 ? pnl / basis * 100 : 0, maxFloatingLoss,
    startDate: ordered[start]?.date ?? null, endDate: bars[endIndex]?.date ?? null,
  };
}
