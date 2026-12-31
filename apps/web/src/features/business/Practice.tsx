import {useState} from "react";
import type {TrainingRun,TrainingSummary} from "../training/types";
import {Action,call,fmt,Grid,useData} from "./common";

type History={runs:{summary:TrainingSummary}[];errors:{run_id:number;day:number;reason:string}[]};
const defaults={count:1,gain:0,loss:10};
const day=(date:string|Date)=>new Date(date).toLocaleDateString("zh-CN",{timeZone:"Asia/Shanghai"});
export function Practice(){
  const {data,pending,refresh}=useData("practice",()=>call<History>("business/practice"));
  const [goal,set]=useState<typeof defaults>(()=>JSON.parse(localStorage.getItem("practice-goals")??"null")??defaults);
  const [selected,select]=useState(0);
  if(!data)return pending;
  const runs=data.runs.map(r=>r.summary);
  const today=runs.filter(r=>day(r.updated_at)===day(new Date()));
  function qualify(r:TrainingSummary){return r.return_pct>=goal.gain && r.drawdown_pct<=goal.loss;}
  const errorAction=(id:number,n:number,reason="")=><Action run={async()=>{
    const value=prompt("错题原因（清空移除）",reason);
    if(value===null)return;
    await call("business/practice/"+id+"?day="+n+"&reason="+encodeURIComponent(value),"PUT");refresh();
  }}>{reason?"编辑":"加入错题本"}</Action>;
  const repeat=(id:number)=><Action run={async()=>{
    const run=await call<TrainingRun>("business/practice/"+id,"POST");
    location.assign("/training?run="+run.id);
  }}>原局重练</Action>;
  return <>
    <div className="biz-metrics">
      <span>已结束（含提前结束）<b>{runs.length} 局</b></span>
      <span>胜率<b>{fmt(runs.filter(r=>r.pnl>0).length/runs.length*100)}%</b></span>
      <span>平均收益<b>{fmt(runs.reduce((s,r)=>s+r.return_pct,0)/runs.length)}%</b></span>
      <span>最大回撤<b>{fmt(runs.reduce((s,r)=>Math.max(s,r.drawdown_pct),0))}%</b></span>
    </div>
    <h3>今日达标 {today.filter(qualify).length} / {goal.count} 局</h3>
    <div className="biz-row">{(["count","gain","loss"] as const).map(k=><label key={k}>
      {{count:"每日局数",gain:"单局最低收益 %",loss:"最大回撤 %"}[k]}
      <input type="number" value={goal[k]} onChange={e=>{
        const value=+e.target.value;
        const next={...goal,[k]:k==="count"?Math.max(1,Math.floor(value)):k==="loss"?Math.max(0,value):value};
        set(next);localStorage.setItem("practice-goals",JSON.stringify(next));
      }}/></label>)}</div>
    <h3>错题本</h3>
    <Grid heads="局号 决策 原因 备注 训练" rows={data.errors.map(e=>[e.run_id,e.day?"第 "+e.day+" 天":"整局",e.reason,errorAction(e.run_id,e.day,e.reason),repeat(e.run_id)])}/>
    <h3>历史成绩</h3>
    <p>原局重练复用行情及费率，从第一天开始，不覆盖原记录。</p>
    <Grid heads="局号 标的 收益 回撤 相对标的 达标 复习 操作 收藏" rows={runs.map(r=>[r.id,r.name,fmt(r.return_pct)+"%",fmt(r.drawdown_pct)+"%",fmt(r.return_pct-r.market_pct)+" 个百分点",qualify(r)?"是":"否",
      <button onClick={()=>select(r.id)}>分析决策</button>,repeat(r.id),errorAction(r.id,0)])}/>
    {selected>0&&<Decisions id={selected} action={errorAction}/>}
  </>;
}
function Decisions({id,action}:{id:number;action:(id:number,day:number)=>React.ReactNode}){
  const {data:r,pending}=useData(String(id),()=>call<TrainingRun>("training/"+id));
  if(!r)return pending;
  let shares=0;
  return <><h3>第 {id} 局 · 买卖时点与仓位</h3><p>方向命中按下一交易日收盘价相对决策日收盘价的涨跌计算。仓位按当日最低价估值。</p>
    <a href={"/training?run="+id}>查看完整行情与决策</a>
    <Grid heads="日期 方向 理由 仓位 次日涨跌 方向命中 资产变动 收藏" rows={r.decisions.map((d,i)=>{
      const index=r.settings.history+i, b=r.bars[index], next=r.bars[index+1];
      const change=next?(next.close/b.close-1)*100:NaN;
      shares+=d.side==="buy"?d.quantity:-d.quantity;
      return [b.date,{buy:"买入",sell:"卖出",hold:"观望",finish:"结束"}[d.side],d.note,fmt(shares*b.low/d.equity*100)+"%",fmt(change),
        !next||!d.quantity?"—":(d.side==="buy"?change>0:change<0)?"是":"否",fmt(d.equity-(i?r.decisions[i-1].equity:r.starting_cash)),action(id,d.day)];
    })}/></>;
}
