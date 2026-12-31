import { useState } from "react";
import { calculateTradeAmount, formatCurrency } from "../replay/tradeFunds";
import type { TrainingRun } from "./types";
import "./trainingLedger.css";

const labels = { buy: "买入", sell: "卖出", hold: "观望", finish: "提前结束" };
const priceFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

function EquityTrend({ run }: { run: TrainingRun }) {
  const values = [run.starting_cash, ...run.decisions.map(decision => decision.equity)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const y = (value: number) => max === min ? 18 : 32 - (value - min) / (max - min) * 28;
  const points = values.map((value, index) => `${4 + 140 * index / (values.length - 1)},${y(value)}`);
  const last = values[values.length - 1];
  return (
    <div className="training-ledger-trend">
      全程资产
      <svg
        role="img"
        aria-label={`初始 ${formatCurrency(run.starting_cash)}，最近一次决策后 ${formatCurrency(last)}`}
        viewBox="0 0 148 36"
        width="148"
        height="36"
      >
        <line x1="4" x2="144" y1={y(run.starting_cash)} y2={y(run.starting_cash)} stroke="var(--line)" strokeDasharray="3 3" />
        <polyline points={points.join(" ")} fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinejoin="round" />
        <circle cx="144" cy={y(last)} r="3" fill="var(--accent)" />
      </svg>
    </div>
  );
}

export function TrainingLedger({ run }: { run: TrainingRun }) {
  const [tradesOnly, setTradesOnly] = useState(false);
  const dates = new Map(run.bars.map(bar => [bar.day, bar.date]));
  let shares = 0;
  const rows = run.decisions.map(decision => {
    const { side, quantity, price, fee } = decision;
    let cashFlow: number | null = null;
    if (side === "buy" || side === "sell") {
      const direction = side === "buy" ? 1 : -1;
      shares += direction * quantity;
      cashFlow = -direction * calculateTradeAmount(side, price, quantity, fee);
    }
    return { decision, shares, cashFlow };
  }).filter(row => !tradesOnly || row.cashFlow !== null).reverse();

  return (
    <section className="panel training-ledger" aria-label="决策记录">
      <header>
        <h2>决策记录 <small>{rows.length} 条 · 最近在前</small></h2>
        {run.decisions.length > 0 && <EquityTrend run={run} />}
        <label>
          <input type="checkbox" checked={tradesOnly} onChange={e => setTradesOnly(e.target.checked)} />
          仅看买卖
        </label>
      </header>
      {rows.length === 0 ? (
        <p className="training-ledger-empty">
          {tradesOnly ? "本局暂无买卖记录。" : "完成第一天的决策后，可在这里回看操作和理由。"}
        </p>
      ) : (
        <div className="training-ledger-scroll" tabIndex={0} role="region" aria-label="每日决策明细">
          <table aria-label="决策后的持仓与资产，持仓按当日最低价估值">
            <thead>
              <tr>
                <th>交易日</th>
                <th>操作</th>
                <th>成交价</th>
                <th>数量（股）</th>
                <th>持仓（股）</th>
                <th>手续费</th>
                <th>资金变动</th>
                <th>决策后资产</th>
                <th>决策理由</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ decision, shares, cashFlow }) => (
                <tr key={decision.day}>
                  <th scope="row">
                    第 {decision.day} 天
                    {dates.get(decision.day) && <small>{dates.get(decision.day)}</small>}
                  </th>
                  <td><span className="training-ledger-side" data-side={decision.side}>{labels[decision.side]}</span></td>
                  <td>{cashFlow == null ? "—" : priceFormat.format(decision.price)}</td>
                  <td>{cashFlow == null ? "—" : decision.quantity.toLocaleString("zh-CN")}</td>
                  <td>{shares.toLocaleString("zh-CN")}</td>
                  <td>{cashFlow == null ? "—" : formatCurrency(decision.fee)}</td>
                  <td>{cashFlow == null ? "—" : `${cashFlow > 0 ? "+" : ""}${formatCurrency(cashFlow)}`}</td>
                  <td>{formatCurrency(decision.equity)}</td>
                  <td>{decision.note || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
