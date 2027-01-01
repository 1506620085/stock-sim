import { type Chart } from "klinecharts";
import { resolveDirection } from "./marketQuote";
import type { MainIndicatorState } from "./mainIndicators";
import { getEnabledMaLines } from "./mainIndicators";
import { getSubIndicatorCalcParams, type SubIndicatorId, type SubIndicatorState } from "./subIndicators";
import type { ChartDisplaySettings, IndicatorSettings, KLineBar } from "./types";
import { crosshairDateBandHeight, mainIndicatorTriggerReservePx, mainIndicatorTooltipOffsetTop, mainIndicatorTooltipTitleMarginTop, mainIndicatorTooltipTitleSize, subIndicatorTriggerReservePx } from "./chartLayout";
import { candlePaneId, crosshairDateBandPaneId, candleUpColor, candleDownColor, candleNoChangeColor, indicatorRiseFallStyles, ChartPaneMetrics, subPaneId, subPaneHeight, subPaneMinHeight } from "./chartLayout";

function buildLastPriceMarkStyle(lastBar?: KLineBar, prevClose?: number) {
  if (!lastBar || prevClose === undefined) {
    return {
      upColor: candleUpColor,
      downColor: candleDownColor,
      noChangeColor: candleNoChangeColor,
    };
  }

  const direction = resolveDirection(lastBar.close - prevClose);
  const markColor = direction === "up" ? candleUpColor : direction === "down" ? candleDownColor : candleNoChangeColor;

  return {
    upColor: lastBar.close >= lastBar.open ? markColor : candleUpColor,
    downColor: lastBar.close < lastBar.open ? markColor : candleDownColor,
    noChangeColor: markColor,
  };
}

export function buildChartStyles(
  display: ChartDisplaySettings,
  bars: KLineBar[] = [],
  legendOffsetLeft = mainIndicatorTriggerReservePx,
  subLegendOffsetLeft = subIndicatorTriggerReservePx,
) {
  const lastIndex = bars.length - 1;
  const lastBar = bars[lastIndex];
  const prevClose = bars[lastIndex - 1]?.close ?? lastBar?.open;

  return {
    candle: {
      bar: {
        upColor: candleUpColor,
        downColor: candleDownColor,
        noChangeColor: candleNoChangeColor,
        upBorderColor: candleUpColor,
        downBorderColor: candleDownColor,
        noChangeBorderColor: candleNoChangeColor,
        upWickColor: candleUpColor,
        downWickColor: candleDownColor,
        noChangeWickColor: candleNoChangeColor,
      },
      priceMark: {
        show: true,
        last: buildLastPriceMarkStyle(lastBar, prevClose),
      },
      tooltip: {
        showRule: "none" as const,
        // 主图叠加指标图例的起点，紧挨切换按钮右侧
        offsetLeft: legendOffsetLeft,
        offsetTop: mainIndicatorTooltipOffsetTop,
        title: {
          show: false,
        },
      },
    },
    indicator: {
      // 与主图 K 线一致：红涨绿跌（覆盖库默认的绿涨红跌）
      ...indicatorRiseFallStyles,
      tooltip: {
        // 副图指标图例起点：与主图同一套「按钮宽 + 间距」口径
        offsetLeft: subLegendOffsetLeft,
        title: {
          marginLeft: 4,
          marginTop: mainIndicatorTooltipTitleMarginTop,
          size: mainIndicatorTooltipTitleSize,
        },
        legend: {
          marginLeft: 6,
          marginTop: mainIndicatorTooltipTitleMarginTop,
          size: mainIndicatorTooltipTitleSize,
        },
      },
    },
    grid: {
      horizontal: {
        show: display.showGrid,
        color: "#edf1ee",
      },
      vertical: {
        show: display.showGrid,
        color: "#f5f7f6",
      },
    },
    crosshair: {
      show: display.showCrosshair,
      horizontal: { show: display.showCrosshair },
      vertical: {
        show: display.showCrosshair,
        line: {
          show: true,
          style: "dashed" as const,
          size: 1,
          dashedValue: [4, 3],
          color: "rgba(23, 32, 28, 0.45)",
        },
      },
    },
  };
}

export function syncIndicators(
  chart: Chart,
  indicators: IndicatorSettings,
  subSlots: SubIndicatorId[],
  mainIndicator: MainIndicatorState,
  subIndicators: SubIndicatorState,
  paneMetrics: ChartPaneMetrics,
) {
  chart.removeIndicator();
  chart.setPaneOptions({ id: candlePaneId, height: paneMetrics.main, minHeight: paneMetrics.mainMin });
  createMainPaneIndicator(chart, mainIndicator);

  if (subSlots.length) {
    // 主图与副图之间插入空白窗格，专供十字光标时间，避免挡住副图指标
    chart.createIndicator(
      {
        name: "DATE_BAND",
        shortName: "",
        styles: {
          tooltip: { showRule: "none" },
          lastValueMark: { show: false },
        },
      },
      {
        pane: {
          id: crosshairDateBandPaneId,
          height: crosshairDateBandHeight,
          minHeight: crosshairDateBandHeight,
          dragEnabled: false,
        },
        // 空白时间条不需要 Y 轴，否则右侧会出现默认刻度（如 6.0000）
        yAxis: {
          needWidget: false,
          createTicks: () => [],
        },
      },
    );
  }

  subSlots.forEach((id, index) => {
    const pane = {
      id: subPaneId(index),
      height: subPaneHeight(id, paneMetrics),
      minHeight: subPaneMinHeight(id, paneMetrics),
    };
    const calcParams = getSubIndicatorCalcParams(subIndicators.params, id);

    if (id === "VOL") {
      createChartIndicator(
        chart,
        {
          name: "VOL",
          calcParams: calcParams ?? [5, 10, 20],
          shouldFormatBigNumber: true,
        },
        { pane },
      );
      return;
    }

    if (id === "BOLL") {
      createChartIndicator(
        chart,
        {
          name: "BOLL",
          calcParams: calcParams ?? [indicators.maSlow, 2],
          precision: 3,
        },
        { pane },
      );
      return;
    }

    if (id === "ENE") {
      createChartIndicator(
        chart,
        {
          name: "ENE",
          calcParams: calcParams ?? [10, 11, 9],
          precision: 3,
        },
        { pane },
      );
      return;
    }

    if (id === "PVT" || !calcParams) {
      createChartIndicator(chart, id, { pane });
      return;
    }

    createChartIndicator(chart, { name: id, calcParams }, { pane });
  });
}

/** 创建指标时强制挂上红涨绿跌，避免沿用库默认绿涨红跌 */
function createChartIndicator(
  chart: Chart,
  indicator: string | (Record<string, unknown> & { name: string }),
  options?: Parameters<Chart["createIndicator"]>[1],
) {
  if (typeof indicator === "string") {
    return chart.createIndicator({ name: indicator, styles: { ...indicatorRiseFallStyles } }, options);
  }
  const prevStyles = (indicator.styles ?? {}) as Record<string, unknown>;
  return chart.createIndicator(
    {
      ...indicator,
      styles: {
        ...indicatorRiseFallStyles,
        ...prevStyles,
      },
    } as Parameters<Chart["createIndicator"]>[0],
    options,
  );
}

function createMainPaneIndicator(chart: Chart, mainIndicator: MainIndicatorState) {
  const { active, params } = mainIndicator;
  if (active === "none") return;

  const stackOptions = { isStack: true, pane: { id: candlePaneId } } as const;

  if (active === "MA") {
    const lines = getEnabledMaLines(params.MA);
    if (!lines.length) return;
    createChartIndicator(
      chart,
      {
        name: "MA",
        calcParams: lines.map((line) => line.period),
        styles: {
          lines: lines.map((line) => ({ color: line.color })),
        },
      },
      stackOptions,
    );
    return;
  }
  if (active === "BOLL") {
    createChartIndicator(
      chart,
      { name: "BOLL", calcParams: [params.BOLL.period, params.BOLL.multiplier], precision: 3 },
      stackOptions,
    );
    return;
  }
  if (active === "BBI") {
    createChartIndicator(chart, { name: "BBI", calcParams: [...params.BBI.periods], precision: 3 }, stackOptions);
    return;
  }
  if (active === "EXPMA") {
    createChartIndicator(chart, { name: "EXPMA", calcParams: [...params.EXPMA.periods], precision: 3 }, stackOptions);
    return;
  }
  if (active === "ENE") {
    createChartIndicator(
      chart,
      {
        name: "ENE",
        calcParams: [params.ENE.period, params.ENE.upperPercent, params.ENE.lowerPercent],
        precision: 3,
      },
      stackOptions,
    );
    return;
  }
  createChartIndicator(
    chart,
    { name: "DKX", calcParams: [params.DKX.midPeriod, params.DKX.maPeriod], precision: 3 },
    stackOptions,
  );
}
