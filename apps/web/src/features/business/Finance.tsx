import {useState} from "react";
import {loadReplaySessions} from "../replay/api";
import {loadTradingRules} from "../notes/api";
import {Action,call,download,fmt,Grid,useData} from "./common";

const limits={max_position:"仓位上限（%）",max_loss:"单笔损失限额（元）",stop:"止损价",target:"止盈价"};
type Plan=Partial<Record<keyof typeof limits|"rule_id",number|null>>;
type Entry={id:number;day:string;side:string;price:number;quantity:number;delta:number;cash:number;position:number;realized:number|null;held_days:number|null;fee:number};
type Report={
  plan:Plan;base:number;cash:number;rows:Entry[];audit_delta:number;mismatches:{id:number}[];
  marks:{trade_id:number;violation:string;title:string|null}[];
  curve:{day:string;equity:number}[];benchmark:{day:string;price:number}[];
  assets:{day:string;cash:number;market_value:number;equity:number;captured_at:string}[];
  history:{created_at:string;entity:string;action:string;item_id:number;delta:number;day:string;note:string;old_note:string}[];
};
const actions:Record<string,string>={OPENING:"期初",UPDATE:"修改",DELETE:"删除",UNDO:"撤销",INSERT:"新增",SETTLE:"结算",RESET:"重置",IMPORT:"导入"};
function Archive(){
  const [from,set]=useState(0);
  const {data,pending}=useData("archive"+from,()=>call<(Report["history"][number]&{session_id:number|null})[]>("business/archive?offset="+from));
  if(!data)return pending;
  return <details><summary>账户全部操作（含已删除会话）</summary>
    <Grid heads="时间 会话 复盘日 操作 对象 金额变化" rows={data.slice(0,50).map(h=>[new Date(h.created_at).toLocaleString(),h.session_id,h.day,actions[h.action]??h.action,(h.session_id?"成交 #":"账户 #")+h.item_id,fmt(h.delta)])}/>
    <div className="biz-row">{from>0&&<button onClick={()=>set(from-50)}>上一页</button>}{data.length>50&&<button onClick={()=>set(from+50)}>下一页</button>}</div>
  </details>;
}
export function Finance(){
  const {data,pending}=useData("sessions",()=>Promise.all([loadReplaySessions(),loadTradingRules({nodeType:"doc"})]));
  const [selected,set]=useState(0);
  if(!data) return pending;
  const [sessions,rules]=data;
  if(!sessions.length)return <><Archive/><p>请在复盘页创建会话，再配置交易风控和查看资产。</p></>;
  const sid=selected||sessions[0].id;
  return <><label className="biz-session">复盘会话<select value={sid} onChange={e=>set(+e.target.value)}>
    {sessions.map(s=><option key={s.id} value={s.id}>#{s.id} {s.name} · {s.currentDate}</option>)}</select></label>
    <Detail key={sid} sid={sid} rules={rules}/><Archive/></>;
}

function Detail({sid,rules}:{sid:number;rules:{id:number;title:string}[]}){
  const {data:d,pending,refresh}=useData(String(sid),()=>call<Report>("business/report/"+sid));
  const [form,set]=useState<Plan>();
  if(!d)return pending;
  const values=form??d.plan;
  const marks=new Map(d.marks.map(m=>[m.trade_id,m]));
  const ledger=[["日期","成交编号","方向","股数","价格","费用","现金变动","余额","持仓","已实现盈亏"],...d.rows.map(r=>[r.day,r.id,r.side==="buy"?"买入":"卖出",r.quantity,r.price,r.fee,r.delta,r.cash,r.position,r.realized])];
  return <>
    <div className="biz-metrics account-metrics">
      <span>资金基数（元）<b>{fmt(d.base)}</b></span>
      <span>可用现金（元）<b>{fmt(d.cash)}</b></span>
      <span>成交笔数<b>{d.rows.length}</b></span>
      <span className={d.audit_delta||d.mismatches.length?"biz-alert":""}>对账差额（元）<b>{fmt(d.audit_delta)}</b></span>
    </div>
    <h3>下单风控</h3><div className="biz-row risk-fields">
      {(Object.keys(limits) as (keyof typeof limits)[]).map(k=><label key={k}>{limits[k]}
        <input type="number" step="any" min="0" placeholder="不限" value={values[k]??""} onChange={e=>set({...values,[k]:e.target.value?Number(e.target.value):null})}/></label>)}
      <label>执行规则<select value={values.rule_id??""} onChange={e=>set({...values,rule_id:+e.target.value||null})}>
        <option value="">无关联</option>{rules.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
      <Action run={async()=>{await call("business/plans/"+sid,"PUT",values);refresh();return "风控设置已保存";}}>保存设置</Action>
    </div>
    <p>新买单按持仓成本占资金基数的比例限仓，损失按止损价差和买入费用估算。止盈止损仅提示，不自动成交。历史导入不受限制。</p>
    <h3>逐笔对账</h3>
    <div className="biz-row">
      <span className={d.audit_delta||d.mismatches.length?"biz-alert":"reconciled"}>{d.audit_delta||d.mismatches.length?"请核对差额及成交记录":"账本与现金一致"} {d.mismatches.map(m=>"#"+m.id).join(" ")}</span>
      <Action run={async()=>download("资金流水-"+sid+".csv",new Blob(["\ufeff"+ledger.map(row=>row.join(",")).join("\r\n")],{type:"text/csv"}))}>导出 CSV</Action>
      <Action run={async()=>{const {Workbook}=await import("exceljs");const book=new Workbook();book.addWorksheet("资金流水").addRows(ledger);download("资金流水-"+sid+".xlsx",new Blob([await book.xlsx.writeBuffer()]));}}>导出 Excel</Action>
    </div>
    <Grid heads="日期 成交编号 方向 数量 成交价 费用 净变动 现金余额 持仓 盈亏 规则 违规记录" rows={d.rows.map((r,i)=>{
      const m=marks.get(r.id);
      return [...ledger[i+1],m?.title,<Action run={async()=>{
        const reason=prompt("违规原因（清空可取消标记）",m?.violation??"");
        if(reason===null)return;
        await call("business/marks/"+r.id+"?reason="+encodeURIComponent(reason),"PUT");refresh();
      }}>{m?.violation||"标记"}</Action>];
    })}/>
    <details><summary>资金与操作历史 · {d.history.length} 条</summary>
      <Grid heads="操作时间 对象 操作 复盘日 资金变化 原备注 新备注" rows={d.history.map(h=>[new Date(h.created_at).toLocaleString(),h.entity==="trades"?"成交 #"+h.item_id:"账户",actions[h.action]??h.action,h.day,fmt(h.delta),h.old_note,h.note])}/>
    </details>
    <details><summary>每日资产快照 · {d.assets.length} 天</summary>
      <p>按收盘价估值，首次保存的快照不会被后续交易或重置覆盖。</p>
      <Action run={async()=>{await call("business/snapshots/"+sid,"POST");refresh();return "已补记缺少的交易日快照";}}>补记快照</Action>
      <Grid heads="交易日 现金 市值 总资产 首次记录" rows={d.assets.map(a=>[a.day,fmt(a.cash),fmt(a.market_value),fmt(a.equity),new Date(a.captured_at).toLocaleString()])}/>
    </details>
    {d.rows.length>0 && <Analysis d={d}/>}
  </>;
}

const sum=(a:number[])=>a.reduce((s,x)=>s+x,0);
const mean=(a:number[])=>a.length?sum(a)/a.length:NaN;
function Analysis({d}:{d:Report}){
  const [unit,set]=useState("月");
  const period=(day:string)=>unit==="季"?day.slice(0,4)+" Q"+Math.ceil(+day.slice(5,7)/3):day.slice(0,unit==="日"?10:unit==="月"?7:4);
  const returns:number[]=[];
  const series=new Map<string,{start:number;end:number}>();
  let previous=d.base;
  for(const p of d.curve){
    if(previous>0)returns.push(p.equity/previous-1);
    const k=period(p.day);
    series.set(k,{start:series.get(k)?.start??previous,end:p.equity});
    previous=p.equity;
  }
  const avg=mean(returns);
  const sigma=Math.sqrt(mean(returns.map(x=>(x-avg)**2)));
  const downside=Math.sqrt(mean(returns.map(x=>Math.min(x,0)**2)));
  const closed=d.rows.filter(r=>r.realized!=null);
  const win=closed.filter(r=>r.realized!>0), loss=closed.filter(r=>r.realized!<0);
  let streak=0,worst=0,adds=0,cuts=0;
  const groups=new Map<string,number[]>(), marks=new Map(d.marks.map(m=>[m.trade_id,m]));
  let cost=0;
  for(const r of d.rows){
    if(r.side==="buy"){if(r.position>r.quantity)adds++; cost-=r.delta;continue;}
    if(r.position>0)cuts++;
    if(r.realized===null)continue;
    streak=Math.min(0,r.realized<0?streak+r.realized:0);worst=Math.min(worst,streak);
    const pct=d.base>0?cost/d.base:NaN;
    for(const key of ["规则 · "+(marks.get(r.id)?.title??"未关联"),"卖出前仓位 · "+(!Number.isFinite(pct)?"无基数":pct<=.3?"≤30%":pct<=.7?"30–70%":">70%")]){
      const values=groups.get(key)??[]; values.push(r.realized);groups.set(key,values);
    }
    cost-=r.delta-r.realized;
  }
  const bench=new Map(d.benchmark.map(b=>[b.day,b.price]));
  const first=bench.get(d.curve[0]?.day),last=bench.get(d.curve[d.curve.length-1]?.day);
  const metrics={
    "夏普比率":fmt(avg*Math.sqrt(252)/sigma),"索提诺比率":fmt(avg*Math.sqrt(252)/downside),
    "盈亏比":fmt(-mean(win.map(r=>r.realized!))/mean(loss.map(r=>r.realized!))),
    "每笔期望（元）":fmt(mean(closed.map(r=>r.realized!))),"最大连亏（元）":fmt(-worst),
    "盈利持有天数":fmt(mean(win.map(r=>r.held_days!))),"亏损持有天数":fmt(mean(loss.map(r=>r.held_days!))),
    "会话收益":d.base>0?fmt((previous/d.base-1)*100)+"%":"—","同期沪深 300":first&&last?fmt((last/first-1)*100)+"%":"待同步"
  };
  return <><h3>交易行为分析</h3>
    <div className="biz-metrics">{Object.entries(metrics).map(([k,v])=><span key={k}>{k}<b>{v}</b></span>)}</div>
    <p>加仓 {adds} 次，部分减仓 {cuts} 次，标记违规 {d.marks.filter(m=>m.violation).length} 笔。收益按收盘价估值，风险比率按 252 日、零无风险利率年化，分母为零时不显示。</p>
    <Grid heads="卖出分组 笔数 胜率 平均盈亏 合计盈亏" rows={Array.from(groups,([k,v])=>[k,v.length,fmt(v.filter(x=>x>0).length/v.length*100)+"%",fmt(mean(v)),fmt(sum(v))])}/>
    <h3>收益日历</h3><div className="biz-row">{["日","月","季","年"].map(u=><button key={u} aria-pressed={u===unit} onClick={()=>set(u)}>{u}</button>)}</div>
    <div className="biz-metrics">{Array.from(series,([k,v])=>{
      const pct=v.start>0?(v.end/v.start-1)*100:NaN;
      return <span key={k} style={{background:Number.isFinite(pct)&&pct!==0?"rgba("+(pct>0?"207,69,52,":"15,145,94,")+Math.min(.32,.06+Math.abs(pct)/50)+")":undefined}}>{k}<b>{fmt(pct)}%</b>{fmt(v.end-v.start)} 元</span>;
    }).reverse()}</div></>;
}
