import type { TradeRecord } from "./types";

// Quantities are NUMERIC(24,4) in PostgreSQL. Avoid leaving a phantom lot after e.g. 0.3 - 0.1 - 0.2.
const shares = (n: number) => Math.round(n * 10000) / 10000;

export function orderedTrades(trades: TradeRecord[]) {
  return [...trades].sort((a, b) =>
    a.date === b.date ? Number(a.id) - Number(b.id) : a.date < b.date ? -1 : 1);
}

export class FifoBook {
  private lots: Array<{ quantity: number; unitCost: number; buyIndex: number }> = [];
  private head = 0;
  quantity = 0;
  cost = 0;
  realized = 0;

  get firstOpen() {
    return this.lots[this.head]?.buyIndex;
  }

  apply(trade: TradeRecord) {
    if (trade.side === "buy") {
      const cost = trade.price * trade.quantity + trade.fee;
      this.lots.push({ quantity: trade.quantity, unitCost: cost / trade.quantity, buyIndex: trade.index });
      this.quantity = shares(this.quantity + trade.quantity);
      this.cost += cost;
      return true;
    }

    let remaining = trade.quantity;
    let consumed = 0;
    while (remaining > 0 && this.head < this.lots.length) {
      const lot = this.lots[this.head];
      const matched = Math.min(lot.quantity, remaining);
      consumed += matched * lot.unitCost;
      lot.quantity = shares(lot.quantity - matched);
      remaining = shares(remaining - matched);
      if (!lot.quantity) this.head++;
    }
    const sold = shares(trade.quantity - remaining);
    this.quantity = shares(this.quantity - sold);
    this.cost = this.quantity ? this.cost - consumed : 0;
    if (sold > 0) this.realized += trade.price * sold - trade.fee - consumed;
    return !remaining;
  }
}

export function fifoPosition(trades: TradeRecord[]) {
  const book = new FifoBook();
  for (const trade of orderedTrades(trades)) book.apply(trade);
  const { quantity, cost, realized, firstOpen } = book;
  return { quantity, cost, avgCost: quantity ? cost / quantity : 0, realized, firstOpen };
}
