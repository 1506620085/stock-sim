import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const load = name => vite.ssrLoadModule("/src/features/replay/" + name + ".ts");
const { calculateReviewMetrics, sessionTrades } = await load("reviewMetrics");
const { calculateAccountEquity } = await load("tradeFunds");
const { accountMetrics } = await load("account");

const bars = [10, 20, 21].map((close, index) => ({ date: "2025-01-0" + (6 + index), close }));
const buy = { id: 1, sessionId: 1, instrumentId: 1, index: 0, date: bars[0].date,
  side: "buy", price: 10, quantity: 100, fee: 0 };
const other = { ...buy, id: 2, sessionId: 2, index: 1, date: bars[1].date, price: 20 };
const sell = { ...other, id: 3, index: 2, date: bars[2].date, price: 21, side: "sell" };
const review = (items, visible, start = null, end = null) =>
  calculateReviewMetrics(items, visible, start, end, bar => bar.close);

test("an empty session has no position and the second sale cannot consume the first lot", () => {
  assert.deepEqual(sessionTrades([buy], 2), []);
  assert.deepEqual(sessionTrades([buy, other, sell], 2), [other, sell]);
  assert.equal(calculateAccountEquity([buy, other, sell]), 100100);
});

test("unchanged open position breaks even and automatic end follows the visible date", () => {
  const same = review([buy], bars.slice(0, 1));
  assert.equal(same.pnl, 0);
  assert.equal(same.pnlRate, 0);
  assert.equal(same.closingValue, 1000);
  assert.equal(review([buy], bars).pnl, 1100);
  assert.equal(review([buy], bars, null, 1).pnl, 0);
});

test("partial sale, fees and opening FIFO cost are included exactly once", () => {
  const items = [{ ...other, fee: 5 }, { ...sell, quantity: 40, fee: 3 }];
  const result = review(items, bars, 3, 3);
  assert.equal(result.openingCost, 2005);
  assert.equal(result.closingValue, 1260);
  assert.equal(result.pnl, 92);
  assert.equal(review(items, bars).pnl, 92);
  assert.equal(review([other, sell], bars).pnl, 100);
});

test("reversed, missing or empty selections cannot produce a saved snapshot", () => {
  assert.equal(review([other, sell], bars, 3, 2).valid, false);
  assert.equal(review([other], bars, null, 3).valid, false);
  assert.equal(review([], bars).valid, false);
});

test("settlement and reset keep the same total P&L and return denominator", () => {
  const metrics = accountMetrics({ starting_cash: 50000, settled_cash: 120,
    realized: 30, retained_pnl: 150, reset_offset: -150 });
  assert.equal(metrics.currentAssets, 50000);
  assert.equal(metrics.totalPnl, 150);
  assert.equal(metrics.returnRate, 0.3);
});
