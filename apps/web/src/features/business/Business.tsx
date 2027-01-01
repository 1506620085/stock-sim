import {useState} from "react";
import {activeAccount} from "../../api/client";
import {AppDialogShell} from "../../components/AppDialog";
import {ShieldCheck, GraduationCap, BookOpen, Database} from "lucide-react";
import {call,useData} from "./common";
import {Finance} from "./Finance";
import {Practice} from "./Practice";
import {Notes} from "./Notes";
import {Market} from "./Market";
import "./business.css";
import "./layout.css";

const pages={"账户与风控": Finance,"训练分析":Practice,"笔记管理":Notes,"行情维护":Market};
export default function Business(){
  const [tab,set]=useState<keyof typeof pages>("账户与风控");
  const Panel=pages[tab];
  const [creating,create]=useState(false);
  const [busy,submit]=useState(false);
  const accounts=useData("accounts",()=>call<{id:number;name:string}[]>("business/accounts"));
  function switchTo(value:string){sessionStorage.setItem("simulation-account",value);location.reload();}
  return <section className="biz">
    <div className="biz-header panel">
      <div className="biz-tabs" role="group" aria-label="业务模块">
        {Object.keys(pages).map((k,i)=>{
          const Icon=[ShieldCheck,GraduationCap,BookOpen,Database][i];
          return <button key={k} aria-pressed={k===tab} onClick={()=>set(k as keyof typeof pages)}><Icon size={17}/>{k}</button>;
        })}
      </div>
      <div className="biz-accounts">
        {accounts.data ? <>
          <select aria-label="当前模拟账户" value={activeAccount} onChange={e=>switchTo(e.target.value)}>
            {accounts.data.map(a=><option value={a.id} key={a.id}>#{a.id} {a.name}</option>)}
          </select>
          <button onClick={()=>create(true)}>新建账户</button>
        </> : <>{accounts.pending}{activeAccount!=="1"&&<button type="button" onClick={()=>switchTo("1")}>返回默认账户</button>}</>}
      </div>
    </div>
    <section key={tab} className="biz-content panel"><Panel/></section>
    <AppDialogShell open={creating} title="新建模拟账户" showCloseButton onClose={()=>{if(!busy)create(false);}}>
      <form className="account-form" onSubmit={async e=>{
        e.preventDefault();
        if(busy)return;
        const fields=new FormData(e.currentTarget);
        submit(true);
        try {
          const id=await call<number>("business/accounts","POST",{name:fields.get("name"),cash:fields.get("cash")});
          switchTo(String(id));
        } catch {submit(false);}
      }}>
        <p>创建后当前标签页将切换账户。复盘、交易与资金独立，训练、笔记和行情共享。</p>
        <label>账户名称<input name="name" required maxLength={48} autoFocus /></label>
        <label>初始资金（元）<input type="number" name="cash" required min="0.01" max="1000000000000" step="0.01" defaultValue="100000"/></label>
        <div className="app-dialog-actions">
          <button type="button" disabled={busy} onClick={()=>create(false)}>取消</button>
          <button className="primary-button" disabled={busy}>{busy?"正在创建…":"创建并切换"}</button>
        </div>
      </form>
    </AppDialogShell>
  </section>;
}
