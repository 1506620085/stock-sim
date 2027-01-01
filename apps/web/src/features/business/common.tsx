import { useEffect, useState, type ReactNode } from "react";
import { apiJson, buildApiUrl } from "../../api/client";
import { showSuccess, showError } from "../../components/ToastProvider";
import { LoadState } from "../../components/LoadState";

export function call<T>(path: string, method = "GET", body?: unknown) {
  return apiJson<T>(buildApiUrl("/api/" + path), {method, ...(body === undefined ? {} :
    {headers: {"Content-Type":"application/json"}, body:JSON.stringify(body)})}, {silent:method==="GET"});
}
export function useData<T>(key: string, load: () => Promise<T>) {
  const [version, change] = useState(0);
  const [result, set] = useState<{key:string; data?:T; error?:boolean}>();
  useEffect(() => {
    let alive = true;
    load().then(data => {if (alive) set({key,data});}).catch(() => {if(alive) set({key,error:true});});
    return () => {alive=false;};
  }, [key,version]);
  const refresh = () => change(v=>v+1);
  const data = result?.key === key ? result.data : undefined;
  const pending = result?.key === key && result.error ? <LoadState message="数据读取失败" retry={refresh}/> : <LoadState message="正在读取数据…"/>;
  return {data, refresh, pending};
}
export function Action({run, children}:{run:()=>Promise<unknown>;children:ReactNode}) {
  const [busy,set] = useState(false);
  return <button type="button" disabled={busy} onClick={async()=>{
    set(true);
    try {const result = await run(); if (typeof result==="string") showSuccess(result);}
    catch (e) {if (!(e as {notified?:boolean}).notified) showError(e instanceof Error ? e.message : "操作失败");}
    finally {set(false);}
  }}>{busy?"处理中…":children}</button>;
}
export const fmt=(x?:number|null)=>x==null||!Number.isFinite(x)?"—":x.toFixed(2);
export function Grid({heads,rows}:{heads:string;rows:ReactNode[][]}) {
  if(!rows.length) return <LoadState empty message="暂无记录"/>;
  return <div className="biz-grid" tabIndex={0} role="region" aria-label={heads}><table><thead><tr>{heads.split(" ").map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell??"—"}</td>)}</tr>)}</tbody></table></div>;
}
export function download(name:string, data:Blob) {
  const a=document.createElement("a");
  a.href=URL.createObjectURL(data); a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
