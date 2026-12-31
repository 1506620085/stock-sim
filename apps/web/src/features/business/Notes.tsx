import {useState} from "react";
import {createTradingRule,loadTradingRules,loadJournalEntries,updateJournalEntry} from "../notes/api";
import {parseEditorContent} from "../notes/treeUtils";
import {buildApiUrl} from "../../api/client";
import {Action,call,download,Grid,useData} from "./common";

type Rev={id:number;entity:string;item_id:number;created_at:string;content:{title?:string;body?:string;reason?:string;[k:string]:unknown}};
type Link={id:number;session_id:number;trade_date:string;side:string;rule_id:number|null;violation:string|null};
type Node={type:string;attrs?:{src?:string;level?:number};text?:string;content?:Node[]};
function md(node:Node):string{
  if(node.text)return node.text;
  if(node.type==="image")return "![]("+node.attrs?.src+")";
  const value=(node.content??[]).map(md).join("");
  if(node.type==="heading")return "#".repeat(node.attrs?.level??1)+" "+value+"\n\n";
  if(node.type==="paragraph"||node.type==="hardBreak")return value+"\n";
  if(node.type==="listItem")return "- "+value;
  return value;
}
function documentBody(body:string,title:string){return parseEditorContent(body,title) as Node;}
function Revisions({trash,changed}:{trash:boolean;changed:()=>void}){
  const [start,set]=useState(0);
  const {data,pending,refresh}=useData(String(trash)+start,()=>call<Rev[]>("business/revisions?trash="+trash+"&offset="+start));
  if(!data)return pending;
  return <>
    <p>{trash?"恢复目录内任一条记录会一起恢复同次删除的目录树。":"恢复会保留当前内容为新版本，不改变目录位置。"}仅记录启用历史功能后的变化。</p>
    {data.slice(0,30).map(r=><details key={r.id}><summary>{new Date(r.created_at).toLocaleString()} · {r.entity==="journal_entries"?"实盘":"知识库"} #{r.item_id} · {(r.content.title??r.content.reason??"").slice(0,65)}</summary>
      <pre>{r.content.body?md(documentBody(r.content.body,r.content.title??"")):JSON.stringify(r.content,null,2)}</pre>
      <Action run={async()=>{
        if(!confirm(trash?"恢复本次删除的记录？":"使用该版本替换当前内容？"))return;
        const n=await call<number>("business/revisions/"+r.id,"POST");refresh();changed();return "已恢复 "+n+" 条";
      }}>恢复</Action></details>)}
    {!data.length&&<p>暂无记录</p>}
    <div className="biz-row">{start>0&&<button onClick={()=>set(start-30)}>上一页</button>}{data.length>30&&<button onClick={()=>set(start+30)}>下一页</button>}</div>
  </>;
}

export function Notes(){
  const [tab,set]=useState("回收站");
  const [id,pick]=useState(0);
  const [file,choose]=useState<File>();
  const {data,pending,refresh}=useData("notes",()=>Promise.all([loadTradingRules({nodeType:"doc"}),loadJournalEntries(),call<Link[]>("business/links")]));
  const [docs,journals,links]=data??[[],[],[]];
  const current=docs.find(d=>d.id===id)??docs[0];
  const pairs=useData("related",()=>call<{left_id:number;right_id:number}[]>("business/related"));
  const linked=(pairs.data??[]).filter(p=>p.left_id===current?.id||p.right_id===current?.id).map(p=>p.left_id===current?.id?p.right_id:p.left_id);
  const body=current?md(documentBody(current.body,current.title)):"";
  const images=Array.from(new Set(Array.from(body.matchAll(/!\[[^\]]*\]\((\/api\/storage\/files\/[^)]+)\)/g),m=>m[1])));
  return <><div className="biz-row">{["回收站","历史版本","关联与附件"].map(k=><button key={k} aria-pressed={tab===k} onClick={()=>set(k)}>{k}</button>)}</div>
    {tab!=="关联与附件"?<Revisions key={tab} trash={tab==="回收站"} changed={refresh}/>:!data?pending:<>
      <h3>Markdown 文件</h3>
      <p>支持标题与段落，复杂排版按纯文本导入。导出保留本地图片引用，附件需另行备份。</p>
      <div className="biz-row"><input type="file" aria-label="选择 Markdown 文件" accept=".md,.markdown" onChange={e=>choose(e.target.files?.[0])}/>
        <Action run={async()=>{
          if(!file||file.size>2*1024*1024)throw Error("请选择不超过 2 MB 的 Markdown 文件");
          const lines=(await file.text()).split(/\r?\n/);
          const title=(lines[0]?.startsWith("# ")?lines.shift()!.slice(2):file.name.replace(/\.\w+$/,"")).trim().slice(0,128);
          const content=["# "+title,...lines].map(line=>{
            const h=/^(#{1,6})\s+/.exec(line);
            const text=h?line.slice(h[0].length):line;
            return {type:h?"heading":"paragraph",attrs:h?{level:h[1].length}:undefined,content:text?[{type:"text",text}]:[]};
          });
          const result=await createTradingRule({title,category:"other",nodeType:"doc",body:JSON.stringify({type:"doc",content})});
          refresh();pick(result.id);return "已导入知识库";
        }}>导入为新笔记</Action>
      </div>
      {current&&<>
        <div className="biz-row"><label>知识库笔记<select value={current.id} onChange={e=>pick(+e.target.value)}>{docs.map(d=><option value={d.id} key={d.id}>{d.title}</option>)}</select></label>
          <button onClick={()=>download(current.title+".md",new Blob([body],{type:"text/markdown"}))}>导出 Markdown</button></div>
        <details><summary>正文与图片 · {images.length} 张</summary><pre>{body}</pre>
          {images.map(src=><p key={src}><a target="_blank" rel="noreferrer" href={buildApiUrl(src)}>{src.split("/").pop()}</a></p>)}</details>
        <details><summary>双向关联 · {linked.length} 篇</summary>
          {pairs.data?<Grid heads="知识库笔记 操作" rows={docs.filter(d=>d.id!==current.id).map(d=>[
            <button onClick={()=>pick(d.id)}>{d.title}</button>,
            <Action run={async()=>{
              await call("business/related/"+current.id+"/"+d.id+"?enabled="+!linked.includes(d.id),"PUT");pairs.refresh();
            }}>{linked.includes(d.id)?"解除关联":"建立关联"}</Action>
          ])}/>:pairs.pending}
        </details>
        <h3>规则执行 · 关联成交 {links.filter(t=>t.rule_id===current.id).length} 笔，违规 {links.filter(t=>t.rule_id===current.id&&t.violation).length} 笔</h3>
        <Grid heads="会话 成交 日期 方向 已关联笔记 操作" rows={links.map(t=>[t.session_id,t.id,t.trade_date,t.side==="buy"?"买入":"卖出",docs.find(d=>d.id===t.rule_id)?.title,
          <Action run={async()=>{
            if(t.rule_id&&t.rule_id!==current.id&&!confirm("替换已关联的笔记？"))return;
            await call("business/links/"+t.id+"?rule="+(t.rule_id===current.id?0:current.id),"PUT");refresh();
          }}>{t.rule_id===current.id?"取消关联":"关联此笔记"}</Action>])}/>
        <h3>关联实盘笔记</h3>
        <Grid heads="日期 标的 理由 操作" rows={journals.map(j=>{
          const included=j.ruleIds.includes(current.id);
          return [j.entryDate,j.symbolName,j.reason,<Action run={async()=>{
            await updateJournalEntry(j.id,{ruleIds:included?j.ruleIds.filter(k=>k!==current.id):[...j.ruleIds,current.id]});refresh();
          }}>{included?"取消关联":"关联此笔记"}</Action>];
        })}/>
      </>}
    </>}
  </>;
}
