import { replayPriceBasisLabel, type ReplayPriceBasis } from "../settings/api";
import { calculatePosition } from "./position";
import { formatNumber } from "./format";

export function PnlPanel({
  position,
  sellPriceBasis,
}: {
  position: ReturnType<typeof calculatePosition>;
  sellPriceBasis: ReplayPriceBasis;
}) {
  const pressurePercent = Math.min(Math.max(position.pressurePercent, 0), 100);
  const markLabel = replayPriceBasisLabel(sellPriceBasis);

  return (
    <section className="panel">
      <div className="section-header">
        <h2>盈亏与压力</h2>
        <span className={position.total >= 0 ? "positive" : "negative"}>{formatNumber(position.total)}</span>
      </div>
      <p className="pnl-basis-hint">浮盈亏与压力按卖出成交价「{markLabel}」估值</p>
      <div className="stat-grid">
        <article>
          <span>持仓</span>
          <strong>{position.quantity.toLocaleString("zh-CN")}</strong>
        </article>
        <article>
          <span>平均成本</span>
          <strong>{position.avgCost ? formatNumber(position.avgCost) : "-"}</strong>
        </article>
        <article>
          <span>已实现</span>
          <strong className={position.realized >= 0 ? "positive" : "negative"}>{formatNumber(position.realized)}</strong>
        </article>
        <article>
          <span>当前浮盈亏</span>
          <strong className={position.floating >= 0 ? "positive" : "negative"}>{formatNumber(position.floating)}</strong>
        </article>
        <article>
          <span>持仓期最大浮亏</span>
          <strong className={position.maxFloatingLoss >= 0 ? "positive" : "negative"}>{formatNumber(position.maxFloatingLoss)}</strong>
        </article>
      </div>
      <div className="pressure-block">
        <div className="pressure-row">
          <span>浮亏压力</span>
          <strong>{pressurePercent.toFixed(0)}%</strong>
        </div>
        <div className="pressure-track">
          <span style={{ width: `${pressurePercent}%` }} />
        </div>
        <p>
          最差估值日：{position.worstLowDate ?? "-"}
          {position.worstLowPrice ? ` / ${formatNumber(position.worstLowPrice)}` : ""}
        </p>
      </div>
      <div className="pain-curve" aria-label={`持仓期间每日按${markLabel}估值的盈亏曲线`}>
        {position.lowPnlCurve.length ? (
          position.lowPnlCurve.map((point) => (
            <span
              className={point.pnl >= 0 ? "positive-bar" : "negative-bar"}
              key={point.date}
              style={{ height: `${Math.max(8, Math.min(100, Math.abs(point.ratio) * 100))}%` }}
              title={`${point.date} ${formatNumber(point.pnl)}`}
            />
          ))
        ) : (
          <em>买入后会显示每日估值压力曲线</em>
        )}
      </div>
    </section>
  );
}
