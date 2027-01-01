import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent, DataZoomComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { apiJson, buildApiUrl } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
import { loadReplaySessions } from "../replay/api";
import { formatCurrency as money } from "../replay/tradeFunds";
import { loadInstruments, loadPreferences, replayPriceBasisLabel } from "../settings/api";
import "./ledger.css";
import { LoadState } from "../../components/LoadState";

echarts.use([LineChart, GridComponent, TooltipComponent, DataZoomComponent, CanvasRenderer]);

type Entry = {
  id: number; day: string; side: "buy" | "sell"; quantity: number; price: number; fee: number;
  delta: number; cash: number; position: number; realized: number | null; held_days: number | null;
};
type Point = { day: string; equity: number; drawdown: number | null };
type Report = {
  session_id: number; as_of: string; hidden: boolean; base: number; starting: number; settled: number;
  offset: number; cash: number; cost: number; realized: number; fees: number; difference: number;
  unmatched: boolean; first_negative: string | null; max_win: number; max_loss: number;
  avg_days: number | null; rows: Entry[]; curve: Point[];
};
type Receipt = {
  operation_id: string; created_at: string; session_id: number; symbol: string | null; name: string | null;
  amount: number; count: number; quantity: number; price: number | null; fee: number; deleted: boolean;
};

const tone = (n: number) => n > 0 ? "positive" : n < 0 ? "negative" : "";
const days = (n: number | null) => n == null ? "—" : n.toFixed(1) + " 天";
const count = (n: number) => n.toLocaleString("zh-CN", { maximumFractionDigits: 4 });

function EquityChart({ points, base }: { points: Point[]; base: number }) {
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

function Entries({ items }: { items: Entry[] }) {
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const rows = items.filter(r => filter === "all" || r.side === filter).reverse();
  return <section className="panel">
    <div className="ledger-tools">
      <h2>成交资金流水 · {rows.length} 笔</h2>
      <select aria-label="筛选方向" value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
        <option value="all">全部方向</option><option value="buy">买入</option><option value="sell">卖出</option>
      </select>
    </div>
    <div className="ledger-scroll">
      <table><thead><tr>{["交易日", "方向", "单价", "数量", "手续费", "资金变动", "成交后现金", "持仓", "平仓盈亏", "持有时长"].map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.slice(page * 25, page * 25 + 25).map(row => <tr key={row.id}>
          <td>{row.day}</td><td>{row.side === "buy" ? "买入" : "卖出"}</td>
          <td>{count(row.price)}</td><td>{count(row.quantity)}</td><td>{money(row.fee)}</td>
          <td className={tone(row.delta)}>{money(row.delta)}</td><td>{money(row.cash)}</td>
          <td>{count(row.position)}</td><td className={tone(row.realized ?? 0)}>{row.realized == null ? "—" : money(row.realized)}</td>
          <td>{days(row.held_days)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {!rows.length && <p>没有符合条件的记录。</p>}
    {rows.length > 25 && <Pager page={page} more={rows.length > (page + 1) * 25} change={setPage} />}
  </section>;
}

function Pager({ page, more, change }: { page: number; more: boolean; change: (page: number) => void }) {
  return <div className="ledger-pager">
    <button type="button" disabled={!page} onClick={() => change(page - 1)}>上一页</button>
    第 {page + 1} 页
    <button type="button" disabled={!more} onClick={() => change(page + 1)}>下一页</button>
  </div>;
}

function Details({ report: r, basis }: { report: Report; basis: string }) {
  const low = r.curve.reduce<Point | null>((worst, point) =>
    point.drawdown != null && point.drawdown < (worst?.drawdown ?? 0) ? point : worst, null);
  const abnormal = r.unmatched || !!r.first_negative || r.difference !== 0;
  return <>
    <section className="panel">
      <div className="ledger-tools">
        <h2>会话对账</h2><span>{r.hidden ? "隐藏未来 · " : ""}截至 {r.as_of}</span>
      </div>
      <dl className="ledger-values">
        <div><dt>期初基准</dt><dd>{money(r.base)}</dd></div>
        <div><dt>可用现金</dt><dd>{money(r.cash)}</dd></div>
        <div><dt>持仓成本</dt><dd>{money(r.cost)}</dd></div>
        <div><dt>已实现盈亏</dt><dd className={tone(r.realized)}>{money(r.realized)}</dd></div>
        <div><dt>累计手续费</dt><dd>{money(r.fees)}</dd></div>
      </dl>
      <p>按当前账户基准重算本会话。初始资金 {money(r.starting)}，结算调整 {money(r.settled)}，重置校准 {money(r.offset)}。不同会话不合并占用资金。</p>
      <div className={abnormal ? "ledger-warning" : "ledger-balanced"}>
        <strong>{abnormal ? "需核对" : "账面平衡"}</strong>　现金 + 持仓成本 − 期初基准 − 已实现盈亏 = {money(r.difference)}
        {r.unmatched && " · 存在未匹配的卖出数量"}{r.first_negative && ` · ${r.first_negative} 首次出现负余额`}
      </div>
    </section>
    {r.curve.length > 0 && <section className="panel">
      <div className="ledger-tools"><h2>权益与回撤</h2><span>蓝线 · 权益（元）　橙线 · 回撤（%）</span></div>
      <dl className="ledger-values">
        <div><dt>期末盯市权益</dt><dd>{money(r.curve[r.curve.length - 1].equity)}</dd></div>
        <div><dt>最大回撤 {low?.day}</dt><dd>{r.base > 0 ? (low?.drawdown ?? 0).toFixed(2) + "%" : "—"}</dd></div>
        <div><dt>最长连盈</dt><dd>{r.max_win} 笔</dd></div>
        <div><dt>最长连亏</dt><dd>{r.max_loss} 笔</dd></div>
        <div><dt>平均持有</dt><dd>{days(r.avg_days)}</dd></div>
      </dl>
      <EquityChart points={r.curve} base={r.base} />
      <p>按{basis}估值，缺少报价时沿用上次估值，首次无报价按成本计算。按卖出逐笔统计连盈连亏，持有时长按先进先出匹配数量加权，单位为自然日。</p>
    </section>}
    <Entries items={r.rows} />
  </>;
}

export function SessionLedger() {
  const [options, setOptions] = useState<{ value: number; label: string }[]>([]);
  const [id, setId] = useState<number | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(false);
  const [revision, reload] = useState(0);
  const [ready, setReady] = useState(false);
  const [basis] = useState(() => loadPreferences().replaySellPriceBasis);
  useEffect(() => {
    let stale = false;
    setReady(false);
    setError(false);
    Promise.all([loadReplaySessions(), loadInstruments()]).then(([sessions, instruments]) => {
      if (stale) return;
      const names = new Map(instruments.map(item => [item.id, item.code + " " + item.name]));
      setOptions(sessions.map(s => ({
        value: s.id, label: `${names.get(s.instrumentId) ?? ""} · #${s.id} ${s.name}${s.archived ? "（归档）" : ""}`,
      })));
      setId(old => sessions.some(s => s.id === old) ? old : sessions[0]?.id ?? null);
      setReady(true);
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [revision]);
  useEffect(() => {
    if (!id || !ready) return;
    let stale = false;
    setError(false);
    setReport(null);
    apiJson<Report>(buildApiUrl("/api/account/ledger/" + id, { mark_basis: basis }))
      .then(value => { if (!stale) setReport(value); })
      .catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [id, ready, basis]);
  return <div className="ledger-page">
    <div className="panel ledger-tools">
      <AppSelect searchable aria-label="对账会话" options={options} value={id} placeholder="选择复盘会话" onChange={setId} />
      <button type="button" onClick={() => reload(n => n + 1)}>刷新</button>
    </div>
    {error ? <LoadState message="资金流水读取失败" retry={()=>reload(n=>n+1)}/> : ready && !id ? <LoadState empty message="暂无复盘会话"/> :
      ready && report && report.session_id === id ? <Details key={id} report={report} basis={replayPriceBasisLabel(basis)} /> : <LoadState message="正在读取资金流水…"/>}
  </div>;
}

export function SettlementHistory() {
  const [page, setPage] = useState(0);
  const [revision, reload] = useState(0);
  const [data, setData] = useState<{ rows: Receipt[]; has_more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    setData(null);
    setFailed(false);
    apiJson<{ rows: Receipt[]; has_more: boolean }>(buildApiUrl("/api/account/settlements", { offset: String(page * 20) }))
      .then(result => { if (!stale) setData(result); })
      .catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [page, revision]);
  return <div className="ledger-page"><section className="panel">
    <div className="ledger-tools"><h2>历史结算凭证</h2><button onClick={() => { setPage(0); reload(n => n + 1); }}>刷新</button></div>
    <p>包含清除记录或删除会话时生成的凭证。重置账户后历史凭证仍保留，累计金额不代表当前余额。旧凭证可能仅含会话编号。</p>
    {failed ? <LoadState message="结算记录读取失败" retry={()=>reload(n=>n+1)}/> : !data ? <LoadState message="正在读取…"/> : !data.rows.length ? <LoadState empty message="暂无结算记录"/> :
      <div className="ledger-scroll"><table>
        <thead><tr>{["结算时间", "会话", "操作", "清除成交", "平仓数量", "平仓单价", "平仓费用", "净变动"].map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{data.rows.map(row => <tr key={row.operation_id}>
          <td>{new Date(row.created_at).toLocaleString("zh-CN", { hour12: false })}</td>
          <td>#{row.session_id} {row.symbol} {row.name}</td><td>{row.deleted ? "删除会话" : "清除记录"}</td>
          <td>{row.count}</td><td>{count(row.quantity)}</td><td>{row.price == null ? "—" : count(row.price)}</td>
          <td>{money(row.fee)}</td><td className={tone(row.amount)}>{money(row.amount)}</td>
        </tr>)}</tbody>
      </table></div>}
    {data && (page > 0 || data.has_more) && <Pager page={page} more={data.has_more} change={setPage} />}
  </section></div>;
}
