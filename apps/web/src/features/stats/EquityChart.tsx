import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent, DataZoomComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { Point } from "./SessionLedger";

echarts.use([LineChart, GridComponent, TooltipComponent, DataZoomComponent, CanvasRenderer]);

export function EquityChart({ points, base }: { points: Point[]; base: number }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current || !points.length) return;
    const chart = echarts.init(host.current);
    chart.setOption({
      animation: false,
      grid: { top: 18, bottom: 56, left: 12, right: 14, containLabel: true },
      tooltip: { trigger: "axis", confine: true },
      xAxis: { type: "category", boundaryGap: false, data: ["期初", ...points.map(p => p.day)] },
      yAxis: [
        { type: "value", scale: true, splitLine: { lineStyle: { color: "#edf1f1" } } },
        { type: "value", max: 0, splitLine: { show: false }, axisLabel: { formatter: "{value}%" } },
      ],
      dataZoom: [{ type: "slider", height: 18, bottom: 8 }],
      series: [
        { name: "权益（元）", type: "line", showSymbol: false, color: "#176c8f",
          data: [base, ...points.map(p => +p.equity.toFixed(2))] },
        { name: "回撤（%）", type: "line", yAxisIndex: 1, showSymbol: false, color: "#bd763a",
          data: [0, ...points.map(p => p.drawdown == null ? null : +p.drawdown.toFixed(2))] },
      ],
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host.current);
    return () => { observer.disconnect(); chart.dispose(); };
  }, [points, base]);
  return <div className="ledger-chart" ref={host} role="img" aria-label="每日盯市权益及回撤曲线" />;
}
