import { type Chart } from "klinecharts";
import { findBarIndexByDate } from "./aggregateKlines";
import type { KLineBar, TradeRecord } from "./types";
import { TRADE_MARKER_TAG_H, TRADE_MARKER_STEM_H, TRADE_MARKER_STACK_GAP, resolveCandlePaneId, convertChartPoint } from "./chartLayout";

type TradeOverlaySpec = {
  markers: Array<{ trade: TradeRecord; trades: TradeRecord[]; dataIndex: number; anchorPrice: number }>;
  regions: Array<{ id: string; startIndex: number; endIndex: number; pnlPercent: number }>;
  avgCost?: number;
  painPoint?: { dataIndex: number; price: number };
};

export type TradeOverlayLayout = {
  pane: { left: number; top: number; width: number; height: number } | null;
  markers: Array<{ trade: TradeRecord; trades: TradeRecord[]; x: number; y: number; side: "buy" | "sell" }>;
  regions: Array<{ id: string; left: number; width: number; pnlPercent: number }>;
  avgCost: { y: number; label: string } | null;
  painPoint: { x: number; y: number } | null;
};


export const emptyTradeOverlayLayout: TradeOverlayLayout = {
  pane: null,
  markers: [],
  regions: [],
  avgCost: null,
  painPoint: null,
};

export function buildTradeOverlaySpec(
  bars: KLineBar[],
  trades: TradeRecord[],
  avgCost?: number | null,
  painPoint?: { date?: string; price?: number },
): TradeOverlaySpec {
  if (!bars.length) {
    return { markers: [], regions: [] };
  }

  const indexedTrades = trades
    .map((trade) => ({ trade, index: resolveTradeBarIndex(bars, trade.date) }))
    .filter((item): item is { trade: TradeRecord; index: number } => item.index !== undefined)
    .sort((a, b) => a.index - b.index || Number(a.trade.id) - Number(b.trade.id));

  // S 锚点取当日最高，B 锚点取当日最低；同日同向只保留一个标记
  const markerMap = new Map<string, { trade: TradeRecord; trades: TradeRecord[]; dataIndex: number; anchorPrice: number }>();
  for (const { trade, index } of indexedTrades) {
    const key = `${index}:${trade.side}`;
    const existing = markerMap.get(key);
    if (existing) {
      existing.trades.push(trade);
      continue;
    }
    const bar = bars[index];
    markerMap.set(key, {
      trade,
      trades: [trade],
      dataIndex: index,
      anchorPrice: trade.side === "buy" ? bar.low : bar.high,
    });
  }
  const markers = [...markerMap.values()];

  const regions = buildHoldingRegions(indexedTrades, bars);
  const painIndex = painPoint?.date ? resolveTradeBarIndex(bars, painPoint.date) : undefined;
  const resolvedAvgCost =
    avgCost != null && Number.isFinite(avgCost) && avgCost > 0 ? avgCost : undefined;

  return {
    markers,
    regions,
    avgCost: resolvedAvgCost,
    painPoint:
      painIndex !== undefined && painPoint?.price !== undefined
        ? { dataIndex: painIndex, price: painPoint.price }
        : undefined,
  };
}

export function resolveTradeBarIndex(bars: KLineBar[], date: string) {
  const exactIndex = bars.findIndex((bar) => bar.date === date);
  if (exactIndex >= 0) return exactIndex;
  const fallbackIndex = findBarIndexByDate(bars, date);
  return fallbackIndex >= 0 && fallbackIndex < bars.length ? fallbackIndex : undefined;
}

export function computeTradeOverlayLayout(chart: Chart, spec: TradeOverlaySpec): TradeOverlayLayout {
  const paneId = resolveCandlePaneId(chart);
  const mainSize = chart.getSize(paneId, "main");
  if (!mainSize) {
    return emptyTradeOverlayLayout;
  }

  const pane = {
    left: mainSize.left,
    top: mainSize.top,
    width: mainSize.width,
    height: mainSize.height,
  };

  const buyDays = new Set(
    spec.markers.filter((marker) => marker.trade.side === "buy").map((marker) => marker.dataIndex),
  );
  const markers = spec.markers
    .map((marker) => {
      const point = convertChartPoint(chart, paneId, marker.dataIndex, marker.anchorPrice);
      if (!point || !Number.isFinite(point.y)) return null;

      const side = marker.trade.side;
      // S 在 K 线上方，B 在下方；同日同向仅一个标记，不再堆叠
      let y = side === "sell" ? point.y - TRADE_MARKER_STEM_H - TRADE_MARKER_TAG_H : point.y;
      const maxY = Math.max(0, pane.height - TRADE_MARKER_TAG_H - TRADE_MARKER_STEM_H);
      y = Math.min(Math.max(0, y), maxY);

      return {
        trade: marker.trade,
        trades: marker.trades,
        x: point.x,
        y,
        side,
      };
    })
    .filter(
      (item): item is { trade: TradeRecord; trades: TradeRecord[]; x: number; y: number; side: "buy" | "sell" } =>
        item !== null,
    );

  const regions = spec.regions
    .map((region) => {
      const start = convertChartPoint(chart, paneId, region.startIndex);
      const end = convertChartPoint(chart, paneId, region.endIndex);
      if (!start || !end) return null;
      const left = Math.min(start.x, end.x);
      const right = Math.max(start.x, end.x);
      const width = Math.max(right - left, 2);
      return {
        id: region.id,
        left,
        width,
        pnlPercent: region.pnlPercent,
      };
    })
    .filter((item): item is { id: string; left: number; width: number; pnlPercent: number } => item !== null);

  let avgCostLayout: { y: number; label: string } | null = null;
  if (spec.avgCost != null) {
    // 取可见区间中点换算 y，保证与当前价格轴刻度对齐
    const dataList = chart.getDataList();
    const midIndex = dataList.length ? Math.floor(dataList.length / 2) : 0;
    const point = convertChartPoint(chart, paneId, midIndex, spec.avgCost);
    if (point && Number.isFinite(point.y)) {
      avgCostLayout = {
        y: Math.min(Math.max(0, point.y), pane.height),
        label: `平均成本：${formatPrice(spec.avgCost)}`,
      };
    }
  }

  let painLayout: { x: number; y: number } | null = null;
  if (spec.painPoint) {
    const point = convertChartPoint(chart, paneId, spec.painPoint.dataIndex, spec.painPoint.price);
    if (point) {
      // 与同日 B 错开：有 B 时 L 下移一格
      const hasBuy = buyDays.has(spec.painPoint.dataIndex);
      let baseY = point.y;
      if (hasBuy) {
        const firstBuy = spec.markers.find(
          (marker) => marker.dataIndex === spec.painPoint!.dataIndex && marker.trade.side === "buy",
        );
        const buyPoint = firstBuy
          ? convertChartPoint(chart, paneId, firstBuy.dataIndex, firstBuy.anchorPrice)
          : null;
        if (buyPoint && Number.isFinite(buyPoint.y)) {
          baseY = buyPoint.y;
        }
      }
      let y = baseY + (hasBuy ? TRADE_MARKER_TAG_H + TRADE_MARKER_STACK_GAP : 0);
      const maxY = Math.max(0, pane.height - TRADE_MARKER_TAG_H - TRADE_MARKER_STEM_H);
      y = Math.min(Math.max(0, y), maxY);
      painLayout = { x: point.x, y };
    }
  }

  return { pane, markers, regions, avgCost: avgCostLayout, painPoint: painLayout };
}


function buildHoldingRegions(indexedTrades: Array<{ trade: TradeRecord; index: number }>, bars: KLineBar[]) {
  const lots: Array<{ trade: TradeRecord; index: number; remaining: number; unitCost: number }> = [];
  const regions: Array<{ id: string; startIndex: number; endIndex: number; pnlPercent: number }> = [];

  for (const item of indexedTrades) {
    const { trade, index } = item;
    if (trade.side === "buy") {
      lots.push({
        trade,
        index,
        remaining: trade.quantity,
        unitCost: (trade.price * trade.quantity + trade.fee) / trade.quantity,
      });
      continue;
    }

    let remainingSell = trade.quantity;
    for (const lot of lots) {
      if (remainingSell <= 0) break;
      if (lot.remaining <= 0) continue;

      const matched = Math.min(lot.remaining, remainingSell);
      regions.push(makeRegion(lot.trade, lot.index, trade, index, lot.unitCost));
      lot.remaining -= matched;
      remainingSell -= matched;
    }
  }

  const lastIndex = bars.length - 1;
  const lastLow = bars[lastIndex]?.low ?? 0;
  for (const lot of lots) {
    if (lot.remaining <= 0) continue;
    const openPnlPercent = ((lastLow - lot.unitCost) / lot.unitCost) * 100;
    regions.push(makeOpenRegion(lot.trade, lot.index, lastIndex, openPnlPercent));
  }

  return regions;
}

function makeRegion(
  buyTrade: TradeRecord,
  buyIndex: number,
  sellTrade: TradeRecord,
  sellIndex: number,
  unitCost: number,
) {
  const pnlPercent = ((sellTrade.price - unitCost) / unitCost) * 100;
  return {
    id: `${buyTrade.id}-${sellTrade.id}`,
    startIndex: buyIndex,
    endIndex: sellIndex,
    pnlPercent,
  };
}

function makeOpenRegion(buyTrade: TradeRecord, buyIndex: number, endIndex: number, pnlPercent: number) {
  return {
    id: `${buyTrade.id}-open`,
    startIndex: buyIndex,
    endIndex,
    pnlPercent,
  };
}

export function formatPercent(value: number) {
  const prefix = value >= 0 ? "+" : "";
  return `${prefix}${value.toFixed(1)}%`;
}

export function formatPrice(value: number) {
  return value.toLocaleString("zh-CN", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });
}
