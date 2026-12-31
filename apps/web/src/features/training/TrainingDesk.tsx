import { useState } from "react";
import { ArrowRight, Eye, EyeOff, Flag, Shuffle } from "lucide-react";
import { AppConfirmDialog } from "../../components/AppDialog";
import { formatCurrency, formatShareCount, normalizeTradeQuantity } from "../replay/tradeFunds";
import { TrainingChart } from "./TrainingChart";
import { TrainingLedger } from "./TrainingLedger";
import { adjustLabels, color, rate } from "./TrainingLobby";
import type { TrainingDecision, TrainingRun, TrainingTrade } from "./types";

type DeskProps = {
  run: TrainingRun;
  busy: boolean;
  onDecide: (decision: TrainingDecision) => void;
  onRepeat: () => void;
  onBack: () => void;
  canRepeat: boolean;
};

const priceFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

function DecisionPanel({ run, busy, onDecide }: Pick<DeskProps, "run" | "busy" | "onDecide">) {
  const [side, setSide] = useState<"buy" | "sell">(run.max_buy === 0 && run.position ? "sell" : "buy");
  const [quantity, setQuantity] = useState(100);
  const [note, setNote] = useState("");
  const [ending, setEnding] = useState(false);
  const current = run.bars[run.bars.length - 1];
  const buying = side === "buy";
  const price = buying ? current.high : current.low;
  const limit = buying ? run.max_buy : run.position;
  const amountValid = quantity > 0 && quantity <= limit && quantity % 100 === 0;
  const last = run.day === run.days;
  const advance = last ? "结束训练" : "进入下一天";
  const action = buying ? "买入" : "卖出";

  function submit(choice: TrainingDecision["side"]) {
    if (busy) return;
    const trade = choice === "buy" || choice === "sell";
    if (trade && !amountValid) return;
    setEnding(false);
    onDecide({ day: run.day, side: choice, quantity: trade ? quantity : 0, note: note.trim() });
  }

  return (
    <aside className="panel tr-order">
      <header className="tr-heading">
        <h2>当天决策</h2>
        {!last && <button className="tr-link" type="button" disabled={busy} onClick={() => setEnding(true)}>
          <Flag size={14} />提前结束
        </button>}
      </header>
      <div className="tr-options tr-sides" role="group" aria-label="买卖方向">
        {(["buy", "sell"] as const).map(value => (
          <button key={value} type="button" data-side={value} aria-pressed={side === value}
            disabled={busy} onClick={() => { setSide(value); setQuantity(100); }}>
            {value === "buy" ? "买入" : "卖出"}
          </button>
        ))}
      </div>
      <div className="tr-price">
        <span>{buying ? "当日最高价" : "当日最低价"}</span>
        <strong>{priceFormat.format(price)}</strong>
      </div>
      <label className="tr-field">
        <span>数量（股）<small>可{action} {limit.toLocaleString("zh-CN")} 股</small></span>
        <input type="number" inputMode="numeric" step="100" min="100" max={limit} disabled={busy || !limit}
          value={limit ? quantity || "" : ""} placeholder="100 股起" onChange={e => setQuantity(Number(e.target.value))} />
      </label>
      <div className="tr-fractions">
        {[4, 3, 2, 1].map(part => {
          const size = normalizeTradeQuantity(limit / part);
          return <button type="button" key={part} disabled={busy || !size} onClick={() => setQuantity(size)}>
            {part === 1 ? "全部" : `1/${part}`}
          </button>;
        })}
      </div>
      <p className="tr-hint" aria-live="polite">
        {!limit ? (buying ? "资金不足以买入一手，可选择观望。" : "当前没有可卖出的持仓。")
          : !amountValid ? "请输入可用范围内 100 股的整数倍。"
          : `成交额 ${formatCurrency(price * quantity)}，另计手续费`}
      </p>
      <label className="tr-field">
        <span>决策理由 <small>{note.length} / 500</small></span>
        <textarea rows={2} maxLength={500} value={note} disabled={busy} onChange={e => setNote(e.target.value)}
          placeholder="记录信号、仓位计划或观望原因（选填）" />
      </label>
      <div className="tr-actions">
        <button type="button" className="primary-button tr-primary" data-side={side}
          disabled={busy || !amountValid} onClick={() => submit(side)}>
          {action}并{advance} <ArrowRight size={16} />
        </button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => submit("hold")}>
          观望并{advance}
        </button>
        <small>{last ? "最后一个交易日，提交后自动揭晓结果。" : "每个交易日只能提交一次，提交后不可回退。"}</small>
      </div>
      <AppConfirmDialog open={ending} title="提前结束训练？"
        message="今天将不再交易，保留已填写的理由。按今天最低价估算持仓价值，揭晓标的和日期，结束后不能续练。"
        confirmLabel="结束并揭晓" cancelLabel="继续训练" onConfirm={() => submit("finish")} onCancel={() => setEnding(false)} />
    </aside>
  );
}

function ResultPanel({ run, busy, onRepeat, onBack, canRepeat }: Omit<DeskProps, "onDecide">) {
  return (
    <aside className="panel tr-result">
      <header className="tr-heading"><Flag size={18} /><h2>{run.status === "stopped" ? "提前结束" : "训练完成"}</h2></header>
      <div className="tr-score">
        <span>本局收益率</span>
        <strong className={color(run.return_pct)}>{rate(run.return_pct)}</strong>
        <span>标的同期涨跌 <b className={color(run.market_pct)}>{rate(run.market_pct)}</b></span>
      </div>
      <dl className="tr-data">
        <div><dt>初始资金</dt><dd>{formatCurrency(run.starting_cash)}</dd></div>
        <div><dt>买卖次数</dt><dd>{run.trade_count} 次</dd></div>
        <div><dt>已付手续费</dt><dd>{formatCurrency(run.fees)}</dd></div>
        <div><dt>最大回撤</dt><dd>{run.drawdown_pct.toFixed(2)}%</dd></div>
      </dl>
      <p className="tr-hint">标的涨跌以首末日收盘价计算。剩余持仓按最后一天最低价估值，不强制卖出，未扣除未来卖出费用。</p>
      <div className="tr-actions">
        {canRepeat && <button type="button" className="primary-button tr-primary" disabled={busy} onClick={onRepeat}>
          <Shuffle size={16} />同条件再抽一局
        </button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={onBack}>返回训练首页</button>
      </div>
    </aside>
  );
}

export function TrainingDesk(props: DeskProps) {
  const { run } = props;
  const active = run.status === "active";
  const hidden = active && run.blind;
  const trades = run.decisions.filter((d): d is TrainingTrade => d.side === "buy" || d.side === "sell");
  const last = run.decisions[run.decisions.length - 1];
  return (
    <div className="tr-desk">
      <div className="tr-market panel">
        <header className="tr-market-title">
          <div>
            <h2>{hidden ? <><EyeOff size={18} />盲测中</> : <><Eye size={18} />{run.name} · {run.symbol}</>}</h2>
            <small>{adjustLabels[run.settings.adjust_type]} · 日 K · {hidden ? "结束后揭晓标的与日期" :
              `${run.start_date} 至 ${run.current_date}`}</small>
          </div>
          <div className="tr-progress" aria-live="polite">
            <strong>第 {run.day} / {run.days} 日</strong>
            <progress aria-label="已完成决策的交易日" value={run.decisions.length} max={run.days} />
          </div>
        </header>
        <TrainingChart bars={run.bars} trades={trades} />
      </div>
      {active ? <DecisionPanel key={run.day} {...props} /> : <ResultPanel {...props} />}
      <section className="tr-portfolio panel" aria-label="本局资产">
        <dl>
          <div><dt>当前资产</dt><dd>{formatCurrency(run.equity)}</dd></div>
          <div><dt>可用资金</dt><dd>{formatCurrency(run.cash)}</dd></div>
          <div><dt>持仓</dt><dd>{formatShareCount(run.position)}</dd></div>
          <div><dt>累计盈亏</dt><dd className={color(run.pnl)}>{formatCurrency(run.pnl)}</dd></div>
          <div><dt>收益率</dt><dd className={color(run.return_pct)}>{rate(run.return_pct)}</dd></div>
          <div><dt>最大回撤</dt><dd>{run.drawdown_pct.toFixed(2)}%</dd></div>
        </dl>
        <p className="tr-hint" role="status">
          {active && last && <span>第 {last.day} 日已保存 · {last.side === "hold" ? "观望" :
            `${last.side === "buy" ? "买入" : "卖出"} ${formatShareCount(last.quantity)}，手续费 ${formatCurrency(last.fee)}`}。 </span>}
          持仓按当日最低价估值，累计已付手续费 {formatCurrency(run.fees)}。
        </p>
      </section>
      <TrainingLedger run={run} />
    </div>
  );
}
