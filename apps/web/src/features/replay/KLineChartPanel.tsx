import { mainIndicatorTriggerReservePx, mainIndicatorTooltipOffsetTop, mainIndicatorTooltipTitleMarginTop, mainIndicatorTooltipTitleSize, subIndicatorTriggerReservePx } from "./chartLayout";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { dispose, init, type Chart, type Crosshair, type KLineData } from "klinecharts";
import { showInfo } from "../../components/ToastProvider";
import { periodToChartSetting } from "./aggregateKlines";
import { MainIndicatorSwitcher } from "./MainIndicatorSwitcher";
import type { MainIndicatorState } from "./mainIndicators";
import { registerCustomIndicators } from "./registerCustomIndicators";
import { SubIndicatorSwitcherDialog, SubIndicatorTrigger } from "./SubIndicatorSwitcher";
import { getActiveSubSlots, type SubIndicatorState } from "./subIndicators";
import type { ChartDisplaySettings, IndicatorSettings, KLineBar, KlinePeriod, TradeRecord } from "./types";
import { formatChartBigNumber, avgCostLabelHoverThresholdPx, resolveChartPaneMetrics, SubPaneLayout, getChartHeight, computeSubPaneLayouts } from "./chartLayout";
import { ReplayDayGuide, syncReplayDayOverlay, computeReplayDayGuide, updateReplayDayLabel, updateCrosshairDateLabel } from "./chartLabels";
import { buildChartStyles, syncIndicators } from "./chartIndicators";
import { TradeOverlayLayout, emptyTradeOverlayLayout, buildTradeOverlaySpec, computeTradeOverlayLayout, formatPercent, formatPrice } from "./chartTrades";

registerCustomIndicators();

type Props = {
  bars: KLineBar[];
  code: string;
  indicators: IndicatorSettings;
  mainIndicator: MainIndicatorState;
  onMainIndicatorChange: (next: MainIndicatorState) => void;
  subIndicators: SubIndicatorState;
  onSubIndicatorsChange: (next: SubIndicatorState) => void;
  chartDisplay: ChartDisplaySettings;
  period?: KlinePeriod;
  selectedDate?: string;
  recenterToken?: number;
  viewScrollDate?: string;
  viewScrollToken?: number;
  trades?: TradeRecord[];
  /** 当前平均持仓成本；无持仓时传 null/undefined，不绘制成本线 */
  avgCost?: number | null;
  painPoint?: { date?: string; price?: number };
  onHoveredBarIndexChange?: (index: number | null) => void;
};



const earliestBarHintMessage = "已显示最早的K线";
const latestBarHintMessage = "已显示最新的K线";
const chartEdgeHintCooldownMs = 1500;
const chartEdgeDragThresholdPx = 6;
/** 主图指标切换按钮与图例之间的间距 */
const mainIndicatorLegendGapPx = 6;


const mainIndicatorTriggerInsetLeftPx = 4;
const subIndicatorTriggerInsetLeftPx = 4;
const subIndicatorTriggerInsetTopPx = 4;
export const KLineChartPanel = memo(function KLineChartPanel({
  bars,
  code,
  indicators,
  mainIndicator,
  onMainIndicatorChange,
  subIndicators,
  onSubIndicatorsChange,
  chartDisplay,
  period = "day",
  selectedDate,
  recenterToken = 0,
  viewScrollDate,
  viewScrollToken = 0,
  trades = [],
  avgCost = null,
  painPoint,
  onHoveredBarIndexChange,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const switcherAnchorRef = useRef<HTMLDivElement | null>(null);
  const replayLabelLayerRef = useRef<HTMLDivElement | null>(null);
  const replayDayLabelRef = useRef<HTMLSpanElement | null>(null);
  const crosshairDateLayerRef = useRef<HTMLDivElement | null>(null);
  const crosshairDateLabelRef = useRef<HTMLSpanElement | null>(null);
  const selectedDateRef = useRef(selectedDate);
  const barsRef = useRef(bars);
  const periodRef = useRef(period);
  const hoveredBarIndexRef = useRef<number | null>(null);
  const onHoveredBarIndexChangeRef = useRef(onHoveredBarIndexChange);
  const subIndicatorsRef = useRef(subIndicators);
  const [legendOffsetLeft, setLegendOffsetLeft] = useState(mainIndicatorTriggerReservePx);
  const [subLegendOffsetLeft, setSubLegendOffsetLeft] = useState(subIndicatorTriggerReservePx);
  const [activeTrades, setActiveTrades] = useState<TradeRecord[] | null>(null);
  const [avgCostLabelVisible, setAvgCostLabelVisible] = useState(false);
  const [subPaneLayouts, setSubPaneLayouts] = useState<SubPaneLayout[]>([]);
  const [subSwitchOpenRequest, setSubSwitchOpenRequest] = useState<{ token: number; focusSlot?: number }>({
    token: 0,
  });
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window === "undefined" ? 900 : window.innerHeight,
  );

  selectedDateRef.current = selectedDate;
  barsRef.current = bars;
  periodRef.current = period;
  onHoveredBarIndexChangeRef.current = onHoveredBarIndexChange;
  subIndicatorsRef.current = subIndicators;

  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const chartData = useMemo<KLineData[]>(
    () =>
      bars.map((bar) => ({
        timestamp: new Date(`${bar.date}T00:00:00`).getTime(),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        close: round(bar.close),
        volume: bar.volume,
      })),
    [bars],
  );
  const activeSubSlots = useMemo(() => getActiveSubSlots(subIndicators), [subIndicators]);
  const paneMetrics = useMemo(() => resolveChartPaneMetrics(viewportHeight), [viewportHeight]);
  const chartHeight = useMemo(() => getChartHeight(activeSubSlots, paneMetrics), [activeSubSlots, paneMetrics]);
  const tradeOverlaySpec = useMemo(
    () =>
      buildTradeOverlaySpec(
        bars,
        trades,
        chartDisplay.showAvgCostLine ? avgCost : null,
        painPoint,
      ),
    [avgCost, bars, chartDisplay.showAvgCostLine, trades, painPoint],
  );
  const tradeOverlaySpecRef = useRef(tradeOverlaySpec);
  const [tradeOverlayLayout, setTradeOverlayLayout] = useState<TradeOverlayLayout>(emptyTradeOverlayLayout);
  const [replayDayGuide, setReplayDayGuide] = useState<ReplayDayGuide | null>(null);

  tradeOverlaySpecRef.current = tradeOverlaySpec;

  useLayoutEffect(() => {
    const anchor = switcherAnchorRef.current;
    const trigger = anchor?.querySelector("button");
    const paneLeft = tradeOverlayLayout.pane?.left ?? 0;
    if (!anchor || !trigger) return;
    // offsetLeft 相对主图 pane，需去掉 pane.left
    const next = Math.ceil(anchor.offsetLeft - paneLeft + trigger.offsetWidth + mainIndicatorLegendGapPx);
    setLegendOffsetLeft((prev) => (prev === next ? prev : next));
  }, [mainIndicator.active, tradeOverlayLayout.pane?.left]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !subPaneLayouts.length) return;
    let next = 0;
    wrap.querySelectorAll<HTMLElement>(".sub-indicator-switcher-anchor").forEach((anchor) => {
      const trigger = anchor.querySelector("button");
      if (!trigger) return;
      // 与主图一致：按钮左侧 inset + 按钮宽 + 与图例间距
      next = Math.max(next, subIndicatorTriggerInsetLeftPx + trigger.offsetWidth + mainIndicatorLegendGapPx);
    });
    if (next <= 0) return;
    setSubLegendOffsetLeft((prev) => (prev === next ? prev : next));
  }, [subPaneLayouts, activeSubSlots]);

  const mainIndicatorSwitcherPosition = useMemo(() => {
    const paneTop = tradeOverlayLayout.pane?.top ?? 0;
    const paneLeft = tradeOverlayLayout.pane?.left ?? 0;
    // 锚点对齐图例文字顶边，高度=字号；按钮用 flex 在该文字行内上下居中
    const textTop = paneTop + mainIndicatorTooltipOffsetTop + mainIndicatorTooltipTitleMarginTop;
    return {
      top: textTop,
      left: paneLeft + mainIndicatorTriggerInsetLeftPx,
      height: mainIndicatorTooltipTitleSize,
    };
  }, [tradeOverlayLayout.pane?.left, tradeOverlayLayout.pane?.top]);

  const syncTradeOverlayLayout = () => {
    const chart = chartRef.current;
    if (!chart) return;
    setTradeOverlayLayout(computeTradeOverlayLayout(chart, tradeOverlaySpecRef.current));
    setReplayDayGuide(computeReplayDayGuide(chart, barsRef.current, selectedDateRef.current));
    setSubPaneLayouts(computeSubPaneLayouts(chart, getActiveSubSlots(subIndicatorsRef.current)));
  };

  useEffect(() => {
    if (!containerRef.current || chartRef.current) return;

    const chart = init(containerRef.current, {
      styles: buildChartStyles(chartDisplay, bars, legendOffsetLeft, subLegendOffsetLeft),
      formatter: {
        formatBigNumber: formatChartBigNumber,
      },
    });

    if (!chart) return;

    chartRef.current = chart;
    applyChartScrollLimits(chart);

    let resizeFrame = 0;
    let viewFrame = 0;
    let pointerStartX = 0;
    let pointerActive = false;
    let lastEdgeHintAt = 0;

    const notifyEdgeScrollBlocked = (message: string) => {
      const now = Date.now();
      if (now - lastEdgeHintAt < chartEdgeHintCooldownMs) return;
      lastEdgeHintAt = now;
      showInfo(message);
    };

    const handleWheel = (event: WheelEvent) => {
      const currentChart = chartRef.current;
      if (!currentChart || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;

      if (event.deltaX > 0 && isChartAtLatestBar(currentChart)) {
        notifyEdgeScrollBlocked(latestBarHintMessage);
        return;
      }

      if (event.deltaX < 0 && isChartAtEarliestBar(currentChart)) {
        notifyEdgeScrollBlocked(earliestBarHintMessage);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerActive = true;
      pointerStartX = event.clientX;
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!pointerActive) return;
      const currentChart = chartRef.current;
      if (!currentChart) return;

      if (isChartAtLatestBar(currentChart) && event.clientX < pointerStartX - chartEdgeDragThresholdPx) {
        notifyEdgeScrollBlocked(latestBarHintMessage);
        return;
      }

      if (isChartAtEarliestBar(currentChart) && event.clientX > pointerStartX + chartEdgeDragThresholdPx) {
        notifyEdgeScrollBlocked(earliestBarHintMessage);
      }
    };

    const handlePointerEnd = () => {
      pointerActive = false;
    };

    const chartContainer = containerRef.current;
    chartContainer.addEventListener("wheel", handleWheel, { passive: true, capture: true });
    chartContainer.addEventListener("pointerdown", handlePointerDown);
    chartContainer.addEventListener("pointermove", handlePointerMove);
    chartContainer.addEventListener("pointerup", handlePointerEnd);
    chartContainer.addEventListener("pointercancel", handlePointerEnd);

    const resizeObserver = new ResizeObserver(() => {
      if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = 0;
        chart.resize();
        updateReplayDayLabel(chart, replayLabelLayerRef.current, replayDayLabelRef.current, selectedDateRef.current);
        updateCrosshairDateLabel(
          chart,
          crosshairDateLayerRef.current,
          crosshairDateLabelRef.current,
          barsRef.current,
          hoveredBarIndexRef.current,
          periodRef.current,
        );
        syncTradeOverlayLayout();
      });
    });
    resizeObserver.observe(containerRef.current);

    const handleViewChange = () => {
      if (viewFrame) return;
      viewFrame = window.requestAnimationFrame(() => {
        viewFrame = 0;
        const currentChart = chartRef.current;
        if (!currentChart) return;
        updateReplayDayLabel(currentChart, replayLabelLayerRef.current, replayDayLabelRef.current, selectedDateRef.current);
        updateCrosshairDateLabel(
          currentChart,
          crosshairDateLayerRef.current,
          crosshairDateLabelRef.current,
          barsRef.current,
          hoveredBarIndexRef.current,
          periodRef.current,
        );
        setTradeOverlayLayout(computeTradeOverlayLayout(currentChart, tradeOverlaySpecRef.current));
        setReplayDayGuide(computeReplayDayGuide(currentChart, barsRef.current, selectedDateRef.current));
      });
    };

    chart.subscribeAction("onScroll", handleViewChange);
    chart.subscribeAction("onZoom", handleViewChange);
    chart.subscribeAction("onVisibleRangeChange", handleViewChange);

    const resolveHoveredBarIndex = (crosshair: Crosshair): number | null => {
      const direct = crosshair.dataIndex ?? crosshair.realDataIndex;
      if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) {
        return Math.floor(direct);
      }

      // klinecharts 10 beta：onCrosshairChange 实际只回传 {x,y,paneId}，dataIndex 只存在内部 store
      const chart = chartRef.current;
      if (!chart || typeof crosshair.x !== "number") return null;

      const converted = chart.convertFromPixel([{ x: crosshair.x, y: crosshair.y ?? 0 }], {
        paneId: crosshair.paneId,
      });
      const point = Array.isArray(converted) ? converted[0] : converted;
      const index = point?.dataIndex;
      if (typeof index === "number" && Number.isFinite(index) && index >= 0) {
        return Math.floor(index);
      }
      return null;
    };

    const syncHoveredBar = (index: number | null) => {
      if (index === hoveredBarIndexRef.current) return;
      hoveredBarIndexRef.current = index;
      onHoveredBarIndexChangeRef.current?.(index);
      const currentChart = chartRef.current;
      if (!currentChart) return;
      updateCrosshairDateLabel(
        currentChart,
        crosshairDateLayerRef.current,
        crosshairDateLabelRef.current,
        barsRef.current,
        index,
        periodRef.current,
      );
    };

    const handleCrosshairChange = (data: unknown) => {
      const crosshair = (data ?? {}) as Crosshair;
      syncHoveredBar(resolveHoveredBarIndex(crosshair));
    };

    const handleChartPointerLeave = () => {
      pointerActive = false;
      syncHoveredBar(null);
    };

    // 挂在 wrap 上：覆盖层/指标切换器不在 canvas 容器内，避免误触发 pointerleave 清空行情
    const chartWrap = wrapRef.current;
    chartWrap?.addEventListener("pointerleave", handleChartPointerLeave);
    chart.subscribeAction("onCrosshairChange", handleCrosshairChange);

    return () => {
      chart.unsubscribeAction("onCrosshairChange", handleCrosshairChange);
      chart.unsubscribeAction("onScroll", handleViewChange);
      chart.unsubscribeAction("onZoom", handleViewChange);
      chart.unsubscribeAction("onVisibleRangeChange", handleViewChange);
      chartContainer.removeEventListener("wheel", handleWheel, true);
      chartContainer.removeEventListener("pointerdown", handlePointerDown);
      chartContainer.removeEventListener("pointermove", handlePointerMove);
      chartContainer.removeEventListener("pointerup", handlePointerEnd);
      chartContainer.removeEventListener("pointercancel", handlePointerEnd);
      chartWrap?.removeEventListener("pointerleave", handleChartPointerLeave);
      resizeObserver.disconnect();
      cancelAnimationFrame(resizeFrame);
      cancelAnimationFrame(viewFrame);
      dispose(chart);
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    chart.setSymbol({ ticker: code, pricePrecision: 2, volumePrecision: 0 });
    chart.setPeriod(periodToChartSetting(period));
    chart.setDataLoader({
      getBars: ({ callback }) => {
        callback(chartData, { backward: false, forward: false });
      },
    });
    chart.resetData();
    applyChartScrollLimits(chart);
  }, [chartData, code, period]);

  // Rebuilding indicators also recreates panes. Keep it independent of pointer and date changes.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    syncIndicators(chart, indicators, activeSubSlots, mainIndicator, subIndicators, paneMetrics);
    const frame = requestAnimationFrame(() => {
      chart.resize();
      syncTradeOverlayLayout();
    });
    return () => cancelAnimationFrame(frame);
  }, [indicators, activeSubSlots, mainIndicator, subIndicators, paneMetrics]);

  useEffect(() => {
    syncTradeOverlayLayout();
  }, [tradeOverlaySpec]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setStyles(buildChartStyles(chartDisplay, bars, legendOffsetLeft, subLegendOffsetLeft));
  }, [chartDisplay, bars, legendOffsetLeft, subLegendOffsetLeft]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    syncReplayDayOverlay(chart, selectedDate);
    updateReplayDayLabel(chart, replayLabelLayerRef.current, replayDayLabelRef.current, selectedDate);
    scrollChartToSelectedDate(chart, selectedDate);
    syncTradeOverlayLayout();
  }, [chartData, recenterToken, selectedDate]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !viewScrollToken || !viewScrollDate) return;
    scrollChartToSelectedDate(chart, viewScrollDate);
    updateReplayDayLabel(chart, replayLabelLayerRef.current, replayDayLabelRef.current, selectedDateRef.current);
  }, [viewScrollToken, viewScrollDate]);

  const barsRangeKey = `${bars.length}:${bars[0]?.date ?? ""}:${bars[bars.length - 1]?.date ?? ""}`;
  useEffect(() => {
    hoveredBarIndexRef.current = null;
    onHoveredBarIndexChangeRef.current?.(null);
    const chart = chartRef.current;
    if (!chart) return;
    updateCrosshairDateLabel(
      chart,
      crosshairDateLayerRef.current,
      crosshairDateLabelRef.current,
      bars,
      null,
      period,
    );
  }, [selectedDate, barsRangeKey, period]);

  useEffect(() => {
    if (!tradeOverlayLayout.avgCost) {
      setAvgCostLabelVisible(false);
    }
  }, [tradeOverlayLayout.avgCost]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const updateAvgCostLabelVisibility = (clientX: number, clientY: number) => {
      const avg = tradeOverlayLayout.avgCost;
      const pane = tradeOverlayLayout.pane;
      if (!avg || !pane) {
        setAvgCostLabelVisible(false);
        return;
      }
      const rect = wrap.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const inPane =
        x >= pane.left &&
        x <= pane.left + pane.width &&
        y >= pane.top &&
        y <= pane.top + pane.height;
      const nearLine = Math.abs(y - (pane.top + avg.y)) <= avgCostLabelHoverThresholdPx;
      setAvgCostLabelVisible(inPane && nearLine);
    };

    const handleMouseMove = (event: MouseEvent) => {
      updateAvgCostLabelVisibility(event.clientX, event.clientY);
    };
    const handleMouseLeave = () => setAvgCostLabelVisible(false);

    wrap.addEventListener("mousemove", handleMouseMove);
    wrap.addEventListener("mouseleave", handleMouseLeave);
    return () => {
      wrap.removeEventListener("mousemove", handleMouseMove);
      wrap.removeEventListener("mouseleave", handleMouseLeave);
    };
  }, [tradeOverlayLayout.avgCost, tradeOverlayLayout.pane]);

  function openSubIndicatorSwitch(focusSlot?: number) {
    setSubSwitchOpenRequest((prev) => ({ token: prev.token + 1, focusSlot }));
  }

  return (
    <div className="kline-chart-wrap" ref={wrapRef}>
      <div
        className="main-indicator-switcher-anchor"
        ref={switcherAnchorRef}
        style={{
          top: `${mainIndicatorSwitcherPosition.top}px`,
          left: `${mainIndicatorSwitcherPosition.left}px`,
          height: `${mainIndicatorSwitcherPosition.height}px`,
        }}
      >
        <MainIndicatorSwitcher onChange={onMainIndicatorChange} value={mainIndicator} />
      </div>
      {subPaneLayouts.map((pane) => (
        <div
          className="main-indicator-switcher-anchor sub-indicator-switcher-anchor"
          key={`sub-trigger-${pane.index}-${pane.indicatorId}`}
          style={{
            top: `${pane.top + subIndicatorTriggerInsetTopPx}px`,
            left: `${pane.left + subIndicatorTriggerInsetLeftPx}px`,
          }}
        >
          <SubIndicatorTrigger indicatorId={pane.indicatorId} onClick={() => openSubIndicatorSwitch(pane.index)} />
        </div>
      ))}
      <SubIndicatorSwitcherDialog
        onChange={onSubIndicatorsChange}
        openRequest={subSwitchOpenRequest}
        value={subIndicators}
      />
      <div className="kline-chart" ref={containerRef} style={{ height: chartHeight }} />
      <div
        className="trade-overlay-layer"
        style={
          tradeOverlayLayout.pane
            ? {
                left: `${tradeOverlayLayout.pane.left}px`,
                top: `${tradeOverlayLayout.pane.top}px`,
                width: `${tradeOverlayLayout.pane.width}px`,
                height: `${tradeOverlayLayout.pane.height}px`,
              }
            : { display: "none" }
        }
      >
        {replayDayGuide
          ? replayDayGuide.segments.map((segment, index) => (
              <div
                aria-hidden="true"
                className="replay-day-guide-segment"
                key={`replay-day-guide-${index}`}
                style={{
                  left: `${replayDayGuide.x}px`,
                  top: `${segment.top}px`,
                  height: `${segment.height}px`,
                }}
              />
            ))
          : null}

        {tradeOverlayLayout.regions.map((region) => (
          <div
            className={`holding-region ${region.pnlPercent >= 0 ? "profit" : "loss"}`}
            key={region.id}
            style={{ left: `${region.left}px`, width: `${region.width}px` }}
          >
            <span>{formatPercent(region.pnlPercent)}</span>
          </div>
        ))}

        {tradeOverlayLayout.avgCost ? (
          <>
            <div aria-hidden="true" className="avg-cost-line" style={{ top: `${tradeOverlayLayout.avgCost.y}px` }} />
            <div
              aria-hidden={!avgCostLabelVisible}
              className={`avg-cost-label${avgCostLabelVisible ? " is-visible" : ""}`}
              style={{ top: `${tradeOverlayLayout.avgCost.y}px` }}
            >
              {tradeOverlayLayout.avgCost.label}
            </div>
          </>
        ) : null}

        {tradeOverlayLayout.markers.map((marker) => {
          const totalQty = marker.trades.reduce((sum, trade) => sum + trade.quantity, 0);
          const sideLabel = marker.side === "buy" ? "买入" : "卖出";
          const title =
            marker.trades.length > 1
              ? `${sideLabel} ${marker.trades.length} 笔 / 共 ${totalQty.toLocaleString("zh-CN")} 股`
              : `${sideLabel} ${formatPrice(marker.trade.price)} / ${marker.trade.quantity.toLocaleString("zh-CN")} 股`;
          return (
            <div
              className={`trade-marker-wrap ${marker.side}`}
              key={`${marker.side}-${marker.trade.id}`}
              style={{ left: `${marker.x}px`, top: `${marker.y}px` }}
            >
              {marker.side === "sell" ? (
                <>
                  <button
                    aria-label="卖出标记"
                    className="trade-marker-tag sell"
                    onClick={() => setActiveTrades(marker.trades)}
                    title={title}
                    type="button"
                  >
                    S
                  </button>
                  <span aria-hidden="true" className="trade-marker-stem sell" />
                </>
              ) : (
                <>
                  <span aria-hidden="true" className="trade-marker-stem buy" />
                  <button
                    aria-label="买入标记"
                    className="trade-marker-tag buy"
                    onClick={() => setActiveTrades(marker.trades)}
                    title={title}
                    type="button"
                  >
                    B
                  </button>
                </>
              )}
            </div>
          );
        })}

        {tradeOverlayLayout.painPoint ? (
          <div
            className="trade-marker-wrap pain"
            style={{ left: `${tradeOverlayLayout.painPoint.x}px`, top: `${tradeOverlayLayout.painPoint.y}px` }}
            title="最差低点"
          >
            <span aria-hidden="true" className="trade-marker-stem pain" />
            <span aria-label="最差低点" className="trade-marker-tag pain">
              L
            </span>
          </div>
        ) : null}

        {activeTrades && activeTrades.length > 0 ? (
          <div className="trade-note-popover">
            <div className="section-header">
              <h2>
                {activeTrades[0].date} {activeTrades[0].side === "buy" ? "买入" : "卖出"}
                {activeTrades.length > 1 ? ` · ${activeTrades.length} 笔` : ""}
              </h2>
              <button onClick={() => setActiveTrades(null)} type="button">
                关闭
              </button>
            </div>
            {activeTrades.length === 1 ? (
              <>
                <p>
                  {formatPrice(activeTrades[0].price)} / {activeTrades[0].quantity.toLocaleString("zh-CN")} 份
                </p>
                <div>{activeTrades[0].note || "未填写笔记"}</div>
              </>
            ) : (
              <div className="trade-note-popover-list">
                {activeTrades.map((trade) => (
                  <div className="trade-note-popover-item" key={trade.id}>
                    <p>
                      {formatPrice(trade.price)} / {trade.quantity.toLocaleString("zh-CN")} 份
                    </p>
                    <div>{trade.note || "未填写笔记"}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
      {selectedDate ? (
        <div className="replay-label-layer" ref={replayLabelLayerRef}>
          <span aria-label="复盘日" className="trade-marker-tag replay" ref={replayDayLabelRef}>
            R
          </span>
        </div>
      ) : null}
      <div className="crosshair-date-label-layer" ref={crosshairDateLayerRef}>
        <span className="crosshair-range-date is-start" data-role="range-start" />
        <span className="crosshair-date-label" ref={crosshairDateLabelRef} />
        <span className="crosshair-range-date is-end" data-role="range-end" />
      </div>
    </div>
  );
});

function applyChartScrollLimits(chart: Chart) {
  chart.setMaxOffsetLeftDistance(0);
  chart.setMaxOffsetRightDistance(0);
}

function isChartAtEarliestBar(chart: Chart) {
  const dataList = chart.getDataList();
  if (!dataList.length) return true;
  return chart.getVisibleRange().realFrom <= 0;
}

function isChartAtLatestBar(chart: Chart) {
  const dataList = chart.getDataList();
  if (!dataList.length) return true;
  return chart.getVisibleRange().realTo >= dataList.length;
}

function scrollChartToSelectedDate(chart: Chart, selectedDate?: string) {
  if (selectedDate) {
    const timestamp = new Date(`${selectedDate}T00:00:00`).getTime();
    chart.scrollToTimestamp(timestamp, 0);
    return;
  }
  chart.scrollToRealTime(0);
}


function round(value: number) {
  return Number(value.toFixed(2));
}
