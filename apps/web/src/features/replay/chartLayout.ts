import { type Chart } from "klinecharts";
import { type SubIndicatorId } from "./subIndicators";
export const crosshairDateBandHeight = 28;
export const mainIndicatorTriggerReservePx = 76;
export const mainIndicatorTooltipOffsetTop = 6;
export const mainIndicatorTooltipTitleMarginTop = 4;
export const mainIndicatorTooltipTitleSize = 12;
export const subIndicatorTriggerReservePx = 76;

export const candlePaneId = "candle_pane";
export const crosshairDateBandPaneId = "crosshair-date-band";
export const replayDayLineOverlayId = "replay-day-line";
/** B/S 标签固定尺寸（与 CSS 保持一致） */
export const TRADE_MARKER_TAG_H = 18;
/** 标签与 K 线锚点之间的固定虚线长度 */
export const TRADE_MARKER_STEM_H = 18;
export const TRADE_MARKER_STACK_GAP = 4;
export const candleUpColor = "#d83a31";
export const candleDownColor = "#15845f";
export const candleNoChangeColor = "#68736e";
/** 指标柱/OHLC/圆点与主图一致：红涨绿跌 */
const indicatorRiseFallColors = {
  upColor: candleUpColor,
  downColor: candleDownColor,
  noChangeColor: candleNoChangeColor,
};
export const indicatorRiseFallStyles = {
  ohlc: { ...indicatorRiseFallColors },
  bars: [{ ...indicatorRiseFallColors }],
  circles: [{ ...indicatorRiseFallColors }],
};
export const chartPaneBackground = "#ffffff";

/** 成交量等大数：一律以「万」为单位（覆盖库默认 K/M/B） */
export function formatChartBigNumber(value: string | number) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return `${value}`;
  return `${+(numeric / 10_000).toFixed(2)}万`;
}

/** 桌面默认窗格高度；短视口按比例收缩 */
const BASE_MAIN_PANE_HEIGHT = 360;
const BASE_MAIN_PANE_MIN_HEIGHT = 300;
const BASE_VOLUME_PANE_HEIGHT = 118;
const BASE_BOLL_PANE_HEIGHT = 126;
const BASE_OSCILLATOR_PANE_HEIGHT = 126;
const BASE_VOLUME_PANE_MIN_HEIGHT = 96;
const BASE_OTHER_SUB_PANE_MIN_HEIGHT = 108;
const xAxisHeight = 36;
/** 主图与副图之间留给十字光标时间标签的高度 */

export const avgCostLabelHoverThresholdPx = 12;

export type ChartPaneMetrics = {
  main: number;
  mainMin: number;
  volume: number;
  boll: number;
  oscillator: number;
  volumeMin: number;
  otherMin: number;
};

function resolveChartScale(viewportHeight: number) {
  if (viewportHeight >= 900) return 1;
  if (viewportHeight <= 640) return 0.7;
  return 0.7 + ((viewportHeight - 640) / (900 - 640)) * 0.3;
}

export function resolveChartPaneMetrics(viewportHeight: number): ChartPaneMetrics {
  const scale = resolveChartScale(viewportHeight);
  const scaled = (value: number, min: number) => Math.max(min, Math.round(value * scale));
  return {
    main: scaled(BASE_MAIN_PANE_HEIGHT, 220),
    mainMin: scaled(BASE_MAIN_PANE_MIN_HEIGHT, 180),
    volume: scaled(BASE_VOLUME_PANE_HEIGHT, 88),
    boll: scaled(BASE_BOLL_PANE_HEIGHT, 96),
    oscillator: scaled(BASE_OSCILLATOR_PANE_HEIGHT, 96),
    volumeMin: scaled(BASE_VOLUME_PANE_MIN_HEIGHT, 72),
    otherMin: scaled(BASE_OTHER_SUB_PANE_MIN_HEIGHT, 84),
  };
}

export function subPaneId(index: number) {
  return `sub-pane-${index}`;
}

export function subPaneHeight(id: SubIndicatorId, metrics: ChartPaneMetrics) {
  if (id === "VOL") return metrics.volume;
  if (id === "BOLL" || id === "ENE") return metrics.boll;
  return metrics.oscillator;
}

export function subPaneMinHeight(id: SubIndicatorId, metrics: ChartPaneMetrics) {
  return id === "VOL" ? metrics.volumeMin : metrics.otherMin;
}

export type SubPaneLayout = {
  index: number;
  indicatorId: SubIndicatorId;
  left: number;
  top: number;
  width: number;
  height: number;
};


export function resolveCandlePaneId(chart: Chart): string {
  const options = chart.getPaneOptions();
  const panes = Array.isArray(options) ? options : options ? [options] : [];
  const matched = panes.find((pane) => pane.id === candlePaneId);
  if (matched?.id) return matched.id;
  const candle = panes.find((pane) => pane.id === "candle" || pane.id?.includes("candle"));
  return candle?.id ?? candlePaneId;
}


export function getChartHeight(subSlots: SubIndicatorId[], paneMetrics: ChartPaneMetrics) {
  return (
    paneMetrics.main +
    xAxisHeight +
    (subSlots.length ? crosshairDateBandHeight : 0) +
    subSlots.reduce((sum, id) => sum + subPaneHeight(id, paneMetrics), 0)
  );
}

export function computeSubPaneLayouts(chart: Chart, subSlots: SubIndicatorId[]): SubPaneLayout[] {
  return subSlots.flatMap((indicatorId, index) => {
    const size = chart.getSize(subPaneId(index), "main");
    if (!size) return [];
    return [
      {
        index,
        indicatorId,
        left: size.left,
        top: size.top,
        width: size.width,
        height: size.height,
      },
    ];
  });
}


export function convertChartPoint(chart: Chart, paneId: string, dataIndex: number, value?: number) {
  const dataList = chart.getDataList();
  if (dataIndex < 0 || dataIndex >= dataList.length) return null;

  const point: { dataIndex: number; timestamp: number; value?: number } = {
    dataIndex,
    timestamp: dataList[dataIndex].timestamp,
  };
  if (value !== undefined) {
    point.value = value;
  }

  const result = chart.convertToPixel(point, { paneId });
  const coord = (Array.isArray(result) ? result[0] : result) as { x?: number; y?: number };
  if (coord.x === undefined || !Number.isFinite(coord.x)) {
    return null;
  }

  return {
    x: coord.x,
    y: coord.y !== undefined && Number.isFinite(coord.y) ? coord.y : 0,
  };
}
