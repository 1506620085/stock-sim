import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const load = name => vite.ssrLoadModule("/src/features/replay/" + name + ".ts");
const { calculateReviewMetrics, reviewsThrough, sessionTrades } = await load("reviewMetrics");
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

test("rewinding hides future snapshots, linked exits and ambiguous legacy reviews", () => {
  const valid = { endTradeId: buy.id, metricsSnapshot: {} };
  const future = { metricsSnapshot: { endDate: sell.date } };
  const linked = { endTradeId: sell.id, metricsSnapshot: { endDate: buy.date } };
  const rows = [valid, future, linked, { metricsSnapshot: {} }];
  assert.deepEqual(reviewsThrough(rows, [buy, sell], buy.date), [valid]);
  assert.deepEqual(reviewsThrough(rows, [buy, sell], sell.date), [valid, future, linked]);
  assert.deepEqual(reviewsThrough(rows, [buy, sell]), []);
});

test("session date writes remain ordered across failures while other sessions progress", async t => {
  const { updateReplaySession } = await load("api");
  const calls = [];
  let rejectFirst;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { current_date } = JSON.parse(options.body);
    calls.push(current_date);
    if (calls.length === 1) return new Promise((_, reject) => { rejectFirst = reject; });
    return Response.json({ id: 1, current_date });
  });
  const first = assert.rejects(updateReplaySession(1, { currentDate: buy.date }));
  const next = updateReplaySession(1, { currentDate: sell.date });
  await updateReplaySession(2, { currentDate: other.date });
  assert.deepEqual(calls, [buy.date, other.date]);
  rejectFirst(new Error("offline"));
  await first;
  assert.equal((await next).currentDate, sell.date);
  assert.deepEqual(calls, [buy.date, other.date, sell.date]);
});

test("each note flushes independently and failed drafts survive remount and retry", async t => {
  const { createDocSaves } = await vite.ssrLoadModule("/src/features/notes/docSaves.ts");
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  const a = { id: 1, nodeType: "doc", createdAt: "a", title: "A", body: "" };
  const b = { ...a, id: 2, title: "B" };
  let release;
  const writes = [];
  const saves = createDocSaves(async (id, draft) => {
    writes.push([id, draft.body]);
    if (id === 2) throw new Error("offline");
    if (draft.body === "first") await new Promise(resolve => { release = resolve; });
  });
  saves.schedule(a, { title: "A", body: "first" }, true);
  saves.schedule(a, { title: "A", body: "latest" });
  saves.schedule(b, { title: "B", body: "retry" });
  const draining = saves.drain();
  release();
  await draining;
  assert.deepEqual(writes, [[1, "first"], [2, "retry"], [1, "latest"]]);
  assert.equal(saves.state(b), "failed");
  const reopened = createDocSaves(async () => {});
  assert.equal(reopened.restore(b).body, "retry");
  assert.equal(reopened.state(b), "recovered");
  reopened.schedule(b, { title: "B", body: "retry" }, true);
  await reopened.drain();
  assert.equal(data.size, 0);
});

test("Excel round trip distinguishes full backups and rejects partial and invalid rows", async () => {
  const { buildReplayExcelBlob, parseReplayExcelFile } = await load("tradeExcel");
  const roundTrip = async (trades, fullBackup = true) => parseReplayExcelFile(await buildReplayExcelBlob({
    instrument: { code: "600099", name: "Test" }, sessionId: 1, trades, reviews: [], fullBackup,
  }));
  const restored = await roundTrip([buy, sell]);
  assert.equal(restored.fullBackup, true);
  assert.deepEqual(restored.trades.map(t => t.exportId), [buy.id, sell.id]);
  await assert.rejects(roundTrip([buy], false), /可见记录/);
  await assert.rejects(roundTrip([buy, buy]), /第 3 行.*重复/);
  await assert.rejects(roundTrip([{ ...buy, price: 0 }]), /第 2 行.*价格/);
});

const { calculatePosition } = await load("position");

test("partial FIFO sales retain the second lot and its fees", () => {
  const trades = [{ ...buy, fee: 2 }, { ...other, fee: 4 }, { ...sell, quantity: 150, fee: 3 }];
  const result = calculatePosition(trades, bars[2], bars, "close");
  assert.equal(result.quantity, 50);
  assert.equal(result.cost, 1002);
  assert.equal(result.realized, 1143);
  assert.equal(result.worstLowDate, bars[1].date);
  assert.deepEqual(calculatePosition([...trades, { ...sell, quantity: 50 }], bars[2], bars).lowPnlCurve, []);
});

test("the last 48 points retain the full holding period scale", () => {
  const history = Array.from({length: 60}, (_, i) => ({ date: String(i), low: i ? 11 : 5 }));
  const result = calculatePosition([buy], history[59], history);
  assert.equal(result.lowPnlCurve.length, 48);
  assert.equal(result.lowPnlCurve[0].ratio, 0.2);
  assert.equal(result.maxFloatingLoss, -500);
});

const cases = JSON.parse(readFileSync(new URL("../../api/tests/fifo_cases.json", import.meta.url), "utf8"));
for (const { label, rows, expected } of cases) {
  test("FIFO parity: " + label, () => {
    const trades = rows.map(([id, side, quantity, price, fee]) => ({ ...buy, id, side, quantity, price, fee }));
    const result = calculatePosition(trades);
    assert.equal(result.quantity, expected[0]);
    assert.ok(Math.abs(result.cost - expected[1]) < 1e-8);
    assert.ok(Math.abs(result.realized - expected[2]) < 1e-8);
    assert.ok(Math.abs(calculateAccountEquity(trades) - 100000 - expected[2]) < 1e-8);
  });
}
