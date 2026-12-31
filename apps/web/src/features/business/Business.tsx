import {useState} from "react";
import {activeAccount} from "../../api/client";
import {Action,call,useData} from "./common";
import {Finance} from "./Finance";
import {Practice} from "./Practice";
import {Notes} from "./Notes";
import {Market} from "./Market";
import "./business.css";

const pages={"账户与风控": Finance,"训练分析":Practice,"笔记管理":Notes,"行情维护":Market};
export default function Business(){
  const [tab,set]=useState<keyof typeof pages>("账户与风控");
  const Panel=pages[tab];
  const accounts=useData("accounts",()=>call<{id:number;name:string}[]>("business/accounts"));
  function switchTo(value:string){sessionStorage.setItem("simulation-account",value);location.reload();}
  return <section className="biz panel">
    <div className="biz-row">
      {Object.keys(pages).map(k=><button key={k} aria-pressed={k===tab} onClick={()=>set(k as keyof typeof pages)}>{k}</button>)}
      <label style={{marginLeft:"auto"}}>当前模拟账户
        <select value={activeAccount} onChange={e=>switchTo(e.target.value)}>
          {(accounts.data??[{id:1,name:"默认账户"}]).map(a=><option value={a.id} key={a.id}>#{a.id} {a.name}</option>)}
        </select>
      </label>
      {accounts.data ? <Action run={async()=>{
        const name=prompt("新模拟账户名称")?.trim(); if(!name) return;
        const cash=prompt("初始资金（元）","100000"); if(!cash) return;
        switchTo(String(await call<number>("business/accounts","POST",{name,cash})));
      }}>新建账户</Action> : <button onClick={()=>switchTo("1")}>返回默认账户</button>}
    </div>
    <p>账户按标签页切换，独立保存复盘、交易、结算与资金。训练、笔记和行情共享。</p>
    <Panel/>
  </section>;
}
