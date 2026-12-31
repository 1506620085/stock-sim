import { ArrowRight, ChevronRight, CirclePlay, EyeOff, History, Shuffle } from "lucide-react";
import { AppDatePicker } from "../../components/AppDatePicker";
import { AppSelect } from "../../components/AppSelect";
import { AppSwitch } from "../../components/AppSwitch";
import { formatCurrency } from "../replay/tradeFunds";
import type { TrainingList, TrainingOptions, TrainingSummary } from "./types";

type Props = {
  list: TrainingList;
  options: TrainingOptions;
  busy: boolean;
  onChange: (value: TrainingOptions) => void;
  onStart: (value: TrainingOptions) => void;
  onOpen: (id: number) => void;
  onMore: () => void;
};

export const adjustLabels = { qfq: "前复权", hfq: "后复权", none: "不复权" };

export const rate = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
export const color = (value: number) => value > 0 ? "tr-up" : value < 0 ? "tr-down" : "";

function Choices<T extends string | number>({ label, value, items, onChange }: {
  label: string;
  value: T;
  items: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="tr-field">
      <span>{label}</span>
      <div className="tr-options" role="group" aria-label={label}>
        {items.map(([id, text]) => (
          <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

function Setup({ options, busy, onChange, onStart }: Pick<Props, "options" | "busy" | "onChange" | "onStart">) {
  const patch = (part: Partial<TrainingOptions>) => onChange({ ...options, ...part });
  const cash = options.starting_cash;
  const invalidCash = !Number.isInteger(cash) || cash < 1000 || cash > 100_000_000;
  const reversed = options.start_from && options.start_to && options.start_from > options.start_to;
  return (
    <form className="panel tr-setup" onSubmit={e => {
      e.preventDefault();
      if (!busy && !invalidCash && !reversed) onStart(options);
    }}>
      <header className="tr-heading"><Shuffle size={19} /><h2>随机开局</h2></header>
      <div className="tr-mode">
        <div>
          <strong>盲测模式</strong>
          <p>{options.blind ? "隐藏名称、代码和日期，结束后揭晓。" : "显示标的和日期，仍然逐日揭开行情。"}</p>
        </div>
        <AppSwitch checked={options.blind} disabled={busy} aria-label="盲测模式" onChange={blind => patch({ blind })} />
      </div>
      <fieldset disabled={busy} className="tr-fields">
        <Choices<TrainingOptions["pool"]> label="抽取范围" value={options.pool}
          items={[["all", "本地行情库"], ["watchlist", "我的自选"], ["market", "全市场"]]} onChange={pool => patch({ pool })} />
        {options.pool === "market" && <small>先在业务中心更新市场清单，抽中后按需联网同步。</small>}
        <label className="tr-field">开局形态（仅按已揭示的近 20 日筛选）
          <select value={options.scene ?? "any"} onChange={e => patch({ scene: e.target.value as TrainingOptions["scene"] })}>
            {Object.entries({any:"不限",bull:"上涨",bear:"下跌",flat:"横盘",volatile:"高波动",quiet:"低波动",breakout:"突破",pullback:"回调",stop:"破位止损练习"}).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <Choices<TrainingOptions["asset_type"]> label="标的类型" value={options.asset_type}
          items={[["all", "全部"], ["stock", "股票"], ["etf", "ETF"]]} onChange={asset_type => patch({ asset_type })} />
        <Choices<TrainingOptions["days"]> label="训练周期（交易日）" value={options.days}
          items={[[10, "10"], [20, "20"], [40, "40"], [60, "60"]]} onChange={days => patch({ days })} />
        <Choices<TrainingOptions["history"]> label="开局前可见日线（根）" value={options.history}
          items={[[20, "20"], [60, "60"], [120, "120"]]} onChange={history => patch({ history })} />
        <label className="tr-field">
          <span>初始资金（元）</span>
          <input type="number" required min={1000} max={100000000} step={1} value={cash || ""}
            onChange={e => patch({ starting_cash: Number(e.target.value) })} />
        </label>
        <div className="tr-field">
          <span>复权方式</span>
          <AppSelect<TrainingOptions["adjust_type"]> aria-label="复权方式" value={options.adjust_type}
            options={([{ value: "qfq", label: "前复权" }, { value: "hfq", label: "后复权" }, { value: "none", label: "不复权" }])}
            disabled={busy} onChange={adjust_type => patch({ adjust_type })} />
        </div>
        <div className="tr-field tr-wide">
          <span>随机开局日期范围 <small>可选，仅限制第一天</small></span>
          <div className="tr-dates">
            <AppDatePicker value={options.start_from ?? ""} maxDate={options.start_to ?? undefined}
              allowClear disabled={busy} placeholder="最早日期不限" onChange={v => patch({ start_from: v || null })} />
            <span>至</span>
            <AppDatePicker value={options.start_to ?? ""} minDate={options.start_from ?? undefined}
              allowClear disabled={busy} placeholder="最晚日期不限" onChange={v => patch({ start_to: v || null })} />
          </div>
        </div>
      </fieldset>
      <p className="tr-hint">
        {invalidCash ? "初始资金请填写 1,000 至 100,000,000 之间的整数。" : reversed ? "请调整开局日期范围。" :
          `每个候选标的至少需要 ${options.history + options.days} 根有效${adjustLabels[options.adjust_type]}日线。仅使用昨天及以前已同步的行情。`}
      </p>
      <button type="submit" className="primary-button tr-primary" disabled={busy || invalidCash || !!reversed}>
        <Shuffle size={17} />随机抽取并开始{options.blind ? "盲测" : "训练"}
      </button>
    </form>
  );
}

function Resume({ run, busy, onOpen }: { run: TrainingSummary; busy: boolean; onOpen: Props["onOpen"] }) {
  return (
    <section className="panel tr-resume">
      <header className="tr-heading"><CirclePlay size={19} /><h2>继续上次训练</h2></header>
      <div className="tr-mode">
        <strong>{run.blind ? "盲测进行中" : `${run.name} · ${run.symbol}`}</strong>
        {run.blind ? <EyeOff size={18} /> : <span>{run.current_date}</span>}
      </div>
      <p>第 <b>{run.day}</b> / {run.days} 个交易日</p>
      <progress value={run.day - 1} max={run.days} aria-label="已完成决策的交易日" />
      <dl className="tr-data">
        <div><dt>本局初始资金</dt><dd>{formatCurrency(run.starting_cash)}</dd></div>
        <div><dt>当前资产</dt><dd>{formatCurrency(run.equity)}</dd></div>
        <div><dt>收益率</dt><dd className={color(run.return_pct)}>{rate(run.return_pct)}</dd></div>
        <div><dt>买卖次数</dt><dd>{run.trade_count} 次</dd></div>
      </dl>
      <p className="tr-hint">进度随每次决策保存。继续本局后可选择提前结束，再抽取新标的。</p>
      <button className="primary-button tr-primary" type="button" disabled={busy} onClick={() => onOpen(run.id)}>
        继续训练 <ArrowRight size={17} />
      </button>
    </section>
  );
}

function HistoryPanel({ list, busy, onOpen, onMore }: Pick<Props, "list" | "busy" | "onOpen" | "onMore">) {
  return (
    <section className="panel tr-history">
      <header className="tr-heading"><History size={19} /><h2>训练记录</h2></header>
      {!list.history.length ? (
        <div className="tr-empty">
          <History aria-hidden size={28} strokeWidth={1.5} />
          <strong>还没有结束的训练</strong>
          <p>结束后可在这里回看真实标的、买卖位置和每天的决策理由。</p>
        </div>
      ) : (
        <div className="tr-history-list">
          {list.history.map(item => (
            <button key={item.id} type="button" disabled={busy} onClick={() => onOpen(item.id)}>
              <span><strong>{item.name} · {item.symbol}</strong>
                <small>{item.start_date} 至 {item.current_date}</small>
              </span>
              <span className="tr-history-kind">{item.blind ? "盲测" : "明牌"} · {item.day} 日
                <small>{item.status === "stopped" ? "提前结束" : `${item.trade_count} 次买卖`}</small>
              </span>
              <b className={color(item.return_pct)}>{rate(item.return_pct)}</b><ChevronRight size={16} />
            </button>
          ))}
          {list.next_cursor != null && <button className="tr-more" type="button" disabled={busy} onClick={onMore}>加载更早记录</button>}
        </div>
      )}
    </section>
  );
}

export function TrainingLobby(props: Props) {
  return (
    <div className="tr-lobby">
      {props.list.active
        ? <Resume run={props.list.active} busy={props.busy} onOpen={props.onOpen} />
        : <Setup {...props} />}
      <div className="tr-overview">
        <section className="panel tr-rules">
          <h2>训练规则</h2>
          <ol>
            <li><strong>抽取行情</strong><span>从符合条件的标的中随机选一只，再随机选择开局日。可在<a href="/watchlist">自选股票</a>中准备行情。</span></li>
            <li><strong>逐日决策</strong><span>每天买入、卖出或观望一次，提交后进入下一天，无法回退。买入取最高价，卖出取最低价。</span></li>
            <li><strong>独立计分</strong><span>沿用开局时的默认费率，持仓按当日最低价估值。训练资金和记录独立，不影响复盘账户。</span></li>
          </ol>
        </section>
        <HistoryPanel {...props} />
      </div>
    </div>
  );
}
