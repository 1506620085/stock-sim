import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { TrainingBar, TrainingTrade } from "./types";
import "./trainingChart.css";

const averages = [
  { period: 5, color: "#ad6300" },
  { period: 10, color: "#2369b8" },
  { period: 20, color: "#8a4db2" },
];

function volumeLabel(value: number) {
  if (value >= 1e8) return `${+(value / 1e8).toFixed(2)}亿`;
  if (value >= 1e4) return `${+(value / 1e4).toFixed(2)}万`;
  return String(+value.toFixed(2));
}

function movingAverage(bars: TrainingBar[], period: number) {
  let sum = 0;
  return bars.map((bar, index) => {
    sum += bar.close;
    if (index >= period) sum -= bars[index - period].close;
    return index + 1 < period ? null : sum / period;
  });
}

function direction(change: number) {
  return change > 0 ? "rise" : change < 0 ? "fall" : "flat";
}

type Props = { bars: TrainingBar[]; trades: TrainingTrade[] };

export function TrainingChart({ bars, trades }: Props) {
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const [cursor, setCursor] = useState<number | null>(null);
  const [range, setRange] = useState(0);
  const [hidden, setHidden] = useState<number[]>([]);
  const hasBars = bars.length > 0;
  const newestDay = bars[bars.length - 1]?.day;
  const lines = useMemo(() => averages.map(line => ({
    ...line, values: movingAverage(bars, line.period),
  })), [bars]);
  const markers = useMemo(() => {
    const byDay = new Map<number, Set<TrainingTrade["side"]>>();
    for (const trade of trades) {
      const sides = byDay.get(trade.day) ?? new Set<TrainingTrade["side"]>();
      sides.add(trade.side);
      byDay.set(trade.day, sides);
    }
    return byDay;
  }, [trades]);

  useEffect(() => {
    const node = plot.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasBars]);

  useEffect(() => setCursor(null), [newestDay, range]);

  if (!hasBars) return <p className="empty-copy">暂无可显示的训练行情</p>;

  const openingIndex = bars.findIndex(b => b.day === 1);
  const dayName = (index: number) => {
    const bar = bars[index];
    if (bar.date) return bar.date;
    return bar.day > 0 ? `第 ${bar.day} 日` : `开局前 ${openingIndex - index} 日`;
  };
  const offset = range ? Math.max(0, bars.length - range) : 0;
  const visible = bars.slice(offset);
  const active = cursor != null && cursor >= offset && cursor < bars.length ? cursor : bars.length - 1;
  const quote = bars[active];
  const previous = bars[active - 1]?.close;
  const change = previous > 0 ? (quote.close / previous - 1) * 100 : null;
  const digits = bars.some(b => [b.open, b.close, b.high, b.low].some(n => +n.toFixed(2) !== n)) ? 3 : 2;
  const price = (n: number) => n.toFixed(digits);
  const enabled = lines.filter(line => !hidden.includes(line.period));
  const maxVolume = Math.max(...visible.map(b => b.volume));
  const prices = visible.flatMap(b => [b.low, b.high]);
  for (const line of enabled) {
    for (const value of line.values.slice(offset)) if (value != null) prices.push(value);
  }
  const high = Math.max(...prices);
  const low = Math.min(...prices);
  const padding = Math.max((high - low) * 0.04, 2 * 10 ** -digits);
  const ceiling = high + padding;
  const floor = Math.max(0, low - padding);
  const left = 5;
  const right = Math.max(left + 1, width - Math.max(56, price(ceiling).length * 7 + 12));
  const top = 23;
  const bottom = width < 500 ? 216 : 268;
  const volumeTop = bottom + 32;
  const baseline = volumeTop + 68;
  const step = (right - left) / visible.length;
  const bodyWidth = Math.min(14, Math.max(1, step * 0.67));
  const x = (i: number) => left + (i + 0.5) * step;
  const y = (v: number) => top + (ceiling - v) / (ceiling - floor) * (bottom - top);
  const labelCount = Math.min(visible.length, Math.max(1, Math.floor((right - left) / 104)));
  const start = openingIndex - offset;
  const focusX = x(active - offset);

  function inspect(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = (event.clientX - bounds.left) * width / bounds.width;
    setCursor(offset + Math.max(0, Math.min(visible.length - 1, Math.floor((point - left) / step))));
  }

  function navigate(event: KeyboardEvent<SVGSVGElement>) {
    switch (event.key) {
      case "ArrowLeft": setCursor(Math.max(offset, active - 1)); break;
      case "ArrowRight": setCursor(Math.min(bars.length - 1, active + 1)); break;
      case "Home": setCursor(offset); break;
      case "End":
      case "Escape": setCursor(null); break;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <div className="training-chart">
      <div className="training-chart-tools">
        <div role="group" aria-label="均线">
          {lines.map(({ period, color, values }) => (
            <button
              type="button"
              key={period}
              aria-pressed={!hidden.includes(period)}
              onClick={() => setHidden(items => items.includes(period)
                ? items.filter(item => item !== period) : [...items, period])}
              style={{ color }}
              title={`切换 ${period} 日均线`}
            >
              MA{period} <b>{values[active] == null ? "—" : price(values[active])}</b>
            </button>
          ))}
        </div>
        <div role="group" aria-label="显示范围" className="training-chart-range">
          {[30, 60, 0].map(count => (
            <button
              key={count}
              type="button"
              aria-pressed={range === count}
              onClick={() => setRange(count)}
            >{count ? `近 ${count} 日` : "全部"}</button>
          ))}
        </div>
      </div>
      <div className="training-chart-quote">
        <strong>{dayName(active)}</strong>
        {([["开", quote.open], ["高", quote.high], ["低", quote.low], ["收", quote.close]] as const)
          .map(([label, value]) => (
            <span key={label}>{label} <b data-trend={direction(value - (previous ?? quote.open))}>{price(value)}</b></span>
          ))}
        <b data-trend={direction(change ?? 0)}>
          {change == null ? "—" : `${change > 0 ? "+" : ""}${change.toFixed(2)}%`}
        </b>
        <span>成交量 <b>{volumeLabel(quote.volume)}</b></span>
      </div>
      <div ref={plot}>
        <svg
          className="training-chart-plot"
          viewBox={`0 0 ${width} ${baseline + 28}`}
          width="100%"
          height={baseline + 28}
          tabIndex={0}
          role="slider"
          aria-label="日 K 行情，使用左右键查看历史"
          aria-valuemin={offset + 1}
          aria-valuemax={bars.length}
          aria-valuenow={active + 1}
          aria-valuetext={`${dayName(active)} 开 ${price(quote.open)} 高 ${price(quote.high)} 低 ${price(quote.low)} 收 ${price(quote.close)}`}
          onPointerDown={inspect}
          onPointerMove={inspect}
          onPointerLeave={event => { if (event.pointerType !== "touch") setCursor(null); }}
          onBlur={() => setCursor(null)}
          onKeyDown={navigate}
        >
          {[0, 1, 2, 3, 4].map(tick => {
            const level = ceiling - (ceiling - floor) * tick / 4;
            return (
              <g key={tick}>
                <line x1={left} x2={right} y1={y(level)} y2={y(level)} stroke="#e7edef" />
                <text x={width - 2} y={y(level) + 4} textAnchor="end">{price(level)}</text>
              </g>
            );
          })}
          <line x1={left} x2={right} y1={volumeTop} y2={volumeTop} stroke="#e7edef" />
          <line x1={left} x2={right} y1={baseline} y2={baseline} stroke="#d8e0dc" />
          <text x={width - 2} y={volumeTop + 5} textAnchor="end">成交量</text>
          <text x={width - 2} y={volumeTop + 21} textAnchor="end">{volumeLabel(maxVolume)}</text>
          {Array.from({ length: labelCount }, (_, tick) => {
            const i = labelCount === 1 ? visible.length - 1 : Math.round(tick * (visible.length - 1) / (labelCount - 1));
            return (
              <text key={i} x={x(i)} y={baseline + 19}
                textAnchor={i === 0 ? "start" : i === visible.length - 1 ? "end" : "middle"}
              >{dayName(offset + i)}</text>
            );
          })}
          {start >= 0 && (
            <line x1={x(start) - step / 2} x2={x(start) - step / 2} y1={top} y2={baseline}
              stroke="#76a8b8" strokeDasharray="4 5" />
          )}
          {visible.map((bar, i) => {
            const center = x(i);
            const edge = center - bodyWidth / 2;
            const height = maxVolume > 0 ? bar.volume / maxVolume * (baseline - volumeTop) : 0;
            return (
              <g key={bar.day} data-trend={direction(bar.close - bar.open)} fill="currentColor">
                <line x1={center} x2={center} y1={y(bar.high)} y2={y(bar.low)} stroke="currentColor" />
                <rect x={edge} y={y(Math.max(bar.close, bar.open))} width={bodyWidth}
                  height={Math.max(1, Math.abs(y(bar.close) - y(bar.open)))} />
                <rect x={edge} y={baseline - height} width={bodyWidth} height={height} opacity={0.68} />
              </g>
            );
          })}
          {enabled.map(line => (
            <polyline key={line.period} stroke={line.color} fill="none" strokeWidth={1.35}
              points={line.values.slice(offset).map((v, i) => v == null ? "" : `${x(i)},${y(v)}`).join(" ")} />
          ))}
          {visible.map((bar, i) => {
            const sides = markers.get(bar.day);
            if (!sides) return null;
            return Array.from(sides, side => {
              const buy = side === "buy";
              const sign = buy ? 1 : -1;
              const pos = buy ? y(bar.low) + 3 : y(bar.high) - 3;
              const span = Math.min(5, step * 0.45);
              return (
                <g key={`${bar.day}-${side}`} transform={`translate(${x(i)},${pos})`}
                  data-trend={buy ? "rise" : "fall"} fill="currentColor">
                  <path d={`M0 0 L${span} ${sign * 6} H${-span}Z`} />
                  {step >= 10 && (
                    <text y={sign * 13} dominantBaseline="central" textAnchor="middle" fontWeight="bold">
                      {buy ? "B" : "S"}
                    </text>
                  )}
                </g>
              );
            });
          })}
          {cursor != null && (
            <g stroke="#648593" strokeDasharray="3 3">
              <line x1={focusX} x2={focusX} y1={top} y2={baseline} />
              <line x1={left} x2={right} y1={y(quote.close)} y2={y(quote.close)} />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
