import {useState} from "react";
import {Action,call,Grid,useData} from "./common";
type Overview={size:number;latest:string;instruments:{id:number;name:string;symbol:string}[];logs:{created_at:string;symbol:string;message:string;success:boolean;written:number}[]};
type Quality={latest:string;gaps:{day:string;halted:boolean}[]};
export function Market(){
  const {data:d,pending,refresh}=useData("market",()=>call<Overview>("market-ops"));
  const [selected,set]=useState(0),[adjust,basis]=useState("qfq"),[progress,status]=useState("");
  const [revision,change]=useState(0);
  if(!d)return pending;
  const key=selected||d.instruments[0]?.id;
  const update=async(ids:number[],repair=false)=>{
    let failed=0;
    for(const [i,id] of ids.entries()){
      status("正在同步 "+(i+1)+" / "+ids.length);
      try{await call("market-ops/sync/"+id+"?adjust="+adjust+"&repair="+repair,"POST");}catch{failed++;}
    }
    status("已处理 "+ids.length+" 个，失败 "+failed+" 个"); refresh();change(n=>n+1);
  };
  return <>
    <h3>基础数据 · 市场清单 {d.size} 个标的</h3>
    <div className="biz-row">{Object.entries({stock:"股票清单",etf:"ETF 清单",calendar:"交易日历",benchmark:"沪深 300"}).map(([k,label])=>
      <Action key={k} run={async()=>{const n=await call<number>("market-ops/refresh/"+k,"POST");refresh();change(n=>n+1);return "已同步 "+n+" 条";}}>更新{label}</Action>)}</div>
    <h3>自选行情</h3>
    {key?<><div className="biz-row">
      <select aria-label="自选标的" value={key} onChange={e=>set(+e.target.value)}>{d.instruments.map(i=><option key={i.id} value={i.id}>{i.symbol} {i.name}</option>)}</select>
      <select aria-label="复权" value={adjust} onChange={e=>basis(e.target.value)}><option value="qfq">前复权</option><option value="hfq">后复权</option><option value="none">不复权</option></select>
      <Action run={()=>update([key])}>增量同步</Action><Action run={()=>update(d.instruments.map(i=>i.id))}>同步全部自选</Action>
      <Action run={()=>update([key],true)}>核对停牌并全量补齐</Action><span role="status">{progress}</span>
    </div><Gaps path={"market-ops/quality/"+key+"?adjust="+adjust} revision={revision}/></>:<p>请先添加自选标的。</p>}
    <h3>维护日志 · 最近 40 次</h3>
    <Grid heads="时间 对象 状态 条数 说明" rows={d.logs.map(l=>[new Date(l.created_at).toLocaleString(),l.symbol,l.success?"成功":"失败",l.written,l.message])}/>
  </>;
}
function Gaps({path,revision}:{path:string;revision:number}){
  const {data:d,pending}=useData(path+revision,()=>call<Quality>(path));
  if(!d)return pending;
  return <><p>日历覆盖至 {d.latest??"尚未更新"}。仅检测本地首末日之间的交易日。每次核对最多 10 个未确认股票停牌日，不填造价格。</p>
    <Grid heads="缺失日期 原因" rows={d.gaps.map(g=>[g.day,g.halted?"已确认停牌":"待核实"])}/></>;
}
