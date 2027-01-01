import { type Chart } from "klinecharts";
import type { KLineBar, KlinePeriod } from "./types";
import { crosshairDateBandHeight } from "./chartLayout";
import { crosshairDateBandPaneId, replayDayLineOverlayId, chartPaneBackground, resolveCandlePaneId, convertChartPoint } from "./chartLayout";
import { resolveTradeBarIndex } from "./chartTrades";

/** 复盘日引导线：在 K 线实体与影线处留空，避免挡住上下影线 */
export type ReplayDayGuide = {
  x: number;
  segments: Array<{ top: number; height: number }>;
};


/** 影线周围额外留白（像素） */
const replayDayGuideCandleGapPx = 6;


export function syncReplayDayOverlay(chart: Chart, _selectedDate?: string) {
  // 复盘日改用 DOM 分段引导线（影线处留空），不再绘制贯穿 K 线的竖线
  chart.removeOverlay({ id: replayDayLineOverlayId });
}

export function computeReplayDayGuide(chart: Chart, bars: KLineBar[], selectedDate?: string): ReplayDayGuide | null {
  if (!selectedDate || !bars.length) return null;

  const dataIndex = resolveTradeBarIndex(bars, selectedDate);
  if (dataIndex === undefined) return null;

  const bar = bars[dataIndex];
  if (!bar) return null;

  const paneId = resolveCandlePaneId(chart);
  const mainSize = chart.getSize(paneId, "main");
  if (!mainSize || mainSize.height <= 0) return null;

  const highPoint = convertChartPoint(chart, paneId, dataIndex, bar.high);
  const lowPoint = convertChartPoint(chart, paneId, dataIndex, bar.low);
  if (!highPoint || !lowPoint || !Number.isFinite(highPoint.y) || !Number.isFinite(lowPoint.y)) {
    return null;
  }

  const x = highPoint.x;
  const candleTop = Math.min(highPoint.y, lowPoint.y) - replayDayGuideCandleGapPx;
  const candleBottom = Math.max(highPoint.y, lowPoint.y) + replayDayGuideCandleGapPx;
  const segments: Array<{ top: number; height: number }> = [];

  if (candleTop > 0) {
    segments.push({ top: 0, height: candleTop });
  }
  if (candleBottom < mainSize.height) {
    segments.push({ top: candleBottom, height: mainSize.height - candleBottom });
  }

  if (!segments.length) return null;
  return { x, segments };
}

export function updateReplayDayLabel(
  chart: Chart,
  labelLayer: HTMLDivElement | null,
  label: HTMLSpanElement | null,
  selectedDate?: string,
) {
  if (!labelLayer || !label) return;

  if (!selectedDate) {
    labelLayer.style.display = "none";
    return;
  }

  const paneId = resolveCandlePaneId(chart);
  const mainSize = chart.getSize(paneId, "main");
  const left = getReplayDayLabelLeft(chart, selectedDate);
  if (left === null || !mainSize) {
    labelLayer.style.display = "none";
    return;
  }

  labelLayer.style.display = "block";
  labelLayer.style.left = `${mainSize.left}px`;
  labelLayer.style.top = `${mainSize.top}px`;
  labelLayer.style.width = `${mainSize.width}px`;
  labelLayer.style.height = `${mainSize.height}px`;
  // 与 B/S 一致：按 K 线位置放置，越出 pane 由 overflow 裁切，不钳制贴边常显
  label.style.left = `${left}px`;
  label.style.transform = "translateX(-50%)";
}

export function updateCrosshairDateLabel(
  chart: Chart,
  labelLayer: HTMLDivElement | null,
  label: HTMLSpanElement | null,
  bars: KLineBar[],
  dataIndex: number | null,
  period: KlinePeriod,
) {
  if (!labelLayer || !label) return;

  const dedicatedBand = resolveDedicatedDateBandRect(chart);
  const rangeStartEl = labelLayer.querySelector<HTMLElement>("[data-role='range-start']");
  const rangeEndEl = labelLayer.querySelector<HTMLElement>("[data-role='range-end']");
  const bar = dataIndex !== null ? bars[dataIndex] : undefined;
  const left = dataIndex !== null ? getBarLabelLeft(chart, dataIndex) : null;

  // 有副图时：常驻白色时间条，副图整体下移，不挡指标
  if (dedicatedBand) {
    labelLayer.style.display = "block";
    labelLayer.style.left = `${dedicatedBand.left}px`;
    labelLayer.style.top = `${dedicatedBand.top}px`;
    labelLayer.style.width = `${dedicatedBand.width}px`;
    labelLayer.style.height = `${dedicatedBand.height}px`;
    labelLayer.style.background = chartPaneBackground;

    const yAxisWidth = chart.getSize(crosshairDateBandPaneId, "yAxis")?.width ?? 0;
    syncVisibleRangeDateLabels(chart, bars, period, rangeStartEl, rangeEndEl, {
      endRightInset: yAxisWidth + 8,
    });

    if (!bar || left === null) {
      label.textContent = "";
      label.style.visibility = "hidden";
      return;
    }

    label.textContent = formatCrosshairBarTime(bar.date, period);
    label.style.visibility = "visible";
    label.style.top = "";
    label.style.transform = "";

    // 贴边时钳制在可视区内，避免最左/最右 K 线时间标签被隐藏
    const paneWidth = dedicatedBand.width - yAxisWidth;
    const labelHalfWidth = label.offsetWidth / 2;
    label.style.left = `${clampLabelCenterLeft(left, paneWidth, labelHalfWidth)}px`;
    return;
  }

  // 无副图时：仅悬停显示时间标签，贴在主图底边
  if (rangeStartEl) rangeStartEl.style.visibility = "hidden";
  if (rangeEndEl) rangeEndEl.style.visibility = "hidden";

  if (!bar || left === null) {
    labelLayer.style.display = "none";
    label.textContent = "";
    label.style.visibility = "hidden";
    return;
  }

  const paneId = resolveCandlePaneId(chart);
  const mainSize = chart.getSize(paneId, "main");
  if (!mainSize) {
    labelLayer.style.display = "none";
    return;
  }

  labelLayer.style.display = "block";
  labelLayer.style.left = `${mainSize.left}px`;
  labelLayer.style.top = `${mainSize.top + mainSize.height - crosshairDateBandHeight}px`;
  labelLayer.style.width = `${mainSize.width}px`;
  labelLayer.style.height = `${crosshairDateBandHeight}px`;
  labelLayer.style.background = "transparent";

  label.textContent = formatCrosshairBarTime(bar.date, period);
  label.style.visibility = "visible";
  label.style.top = "";
  label.style.transform = "";

  const labelHalfWidth = label.offsetWidth / 2;
  label.style.left = `${clampLabelCenterLeft(left, mainSize.width, labelHalfWidth)}px`;
}

function syncVisibleRangeDateLabels(
  chart: Chart,
  bars: KLineBar[],
  period: KlinePeriod,
  startEl: HTMLElement | null,
  endEl: HTMLElement | null,
  layout: { endRightInset: number },
) {
  if (!startEl || !endEl || !bars.length) {
    if (startEl) startEl.style.visibility = "hidden";
    if (endEl) endEl.style.visibility = "hidden";
    return;
  }

  const { fromIndex, toIndex } = resolveVisibleBarIndexRange(chart, bars.length);
  const startBar = bars[fromIndex];
  const endBar = bars[toIndex];
  if (!startBar || !endBar) {
    startEl.style.visibility = "hidden";
    endEl.style.visibility = "hidden";
    return;
  }

  startEl.textContent = formatCrosshairBarTime(startBar.date, period);
  startEl.style.visibility = "visible";
  startEl.style.top = "";

  endEl.textContent = formatCrosshairBarTime(endBar.date, period);
  endEl.style.visibility = "visible";
  endEl.style.top = "";
  endEl.style.right = `${layout.endRightInset}px`;
}

function resolveVisibleBarIndexRange(chart: Chart, barCount: number) {
  const range = chart.getVisibleRange();
  const fromIndex = Math.min(barCount - 1, Math.max(0, Math.floor(range.realFrom)));
  const toIndex = Math.min(barCount - 1, Math.max(fromIndex, Math.ceil(range.realTo) - 1));
  return { fromIndex, toIndex };
}

function resolveDedicatedDateBandRect(chart: Chart) {
  // 优先用整行 root（含右侧 Y 轴区域），避免时间条旁露出默认刻度
  const rootSize = chart.getSize(crosshairDateBandPaneId, "root");
  if (rootSize && rootSize.height > 0) {
    return {
      left: rootSize.left,
      top: rootSize.top,
      width: rootSize.width,
      height: rootSize.height,
    };
  }

  const bandSize = chart.getSize(crosshairDateBandPaneId, "main");
  if (!bandSize || bandSize.height <= 0) return null;

  const yAxisSize = chart.getSize(crosshairDateBandPaneId, "yAxis");
  const width = yAxisSize ? Math.max(bandSize.width, yAxisSize.left + yAxisSize.width - bandSize.left) : bandSize.width;
  return {
    left: bandSize.left,
    top: bandSize.top,
    width,
    height: bandSize.height,
  };
}

function formatCrosshairBarTime(date: string, period: KlinePeriod) {
  if (period === "year") return date.slice(0, 4);
  if (period === "month") return date.slice(0, 7);
  if (period === "quarter") {
    const [year, month] = date.split("-").map(Number);
    return `${year}-Q${Math.ceil(month / 3)}`;
  }
  return date;
}

/** 十字光标时间标签中心点钳制到绘图区内，贴边时贴紧左右，文案仍随 K 线更新 */
function clampLabelCenterLeft(left: number, paneWidth: number, labelHalfWidth: number): number {
  if (paneWidth <= 0) return left;
  if (labelHalfWidth <= 0) {
    return Math.min(Math.max(left, 0), paneWidth);
  }
  const min = labelHalfWidth;
  const max = Math.max(min, paneWidth - labelHalfWidth);
  return Math.min(Math.max(left, min), max);
}

function getReplayDayLabelLeft(chart: Chart, selectedDate: string): number | null {
  const paneId = resolveCandlePaneId(chart);
  const timestamp = new Date(`${selectedDate}T00:00:00`).getTime();
  const dataList = chart.getDataList();
  const dataIndex = dataList.findIndex((item) => item.timestamp === timestamp);
  const point = dataIndex >= 0 ? { dataIndex, timestamp } : { timestamp };

  const result = chart.convertToPixel(point, { paneId });
  const coord = (Array.isArray(result) ? result[0] : result) as { x?: number };
  if (coord.x === undefined || !Number.isFinite(coord.x)) {
    return null;
  }

  return coord.x;
}

function getBarLabelLeft(chart: Chart, dataIndex: number): number | null {
  const paneId = resolveCandlePaneId(chart);
  const result = chart.convertToPixel({ dataIndex }, { paneId });
  const coord = (Array.isArray(result) ? result[0] : result) as { x?: number };
  if (coord.x === undefined || !Number.isFinite(coord.x)) {
    return null;
  }
  return coord.x;
}
