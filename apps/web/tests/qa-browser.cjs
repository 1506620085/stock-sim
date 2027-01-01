// Run only against the separate restored QA stack.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 assert.equal(process.env.STOCK_QA,'isolated');
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1550,height:950}});
 const base=process.env.QA_PREVIEW?"http://127.0.0.1:14173":"http://127.0.0.1:15173";
 assert.deepEqual(await (await page.request.get(base+"/api/qa/isolated")).json(),{isolated:true});
 page.setDefaultTimeout(4500);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),new URL(r.url()).pathname])});
 const text=t=>page.getByText(t,{exact:true}).first();
 const click=t=>text(t).click();
 const visible=t=>text(t).waitFor();
 const nav=t=>page.getByRole('navigation').getByRole('button',{name:t,exact:true}).click();
 const wait=()=>page.waitForLoadState('networkidle');
 await page.goto(base+'/watchlist');
 await wait();
 async function check(name,fn){
   try{await nav(name);await wait();await fn();await wait();
    assert.equal(await page.getByRole('navigation').locator('[aria-current="page"]').count(),1);
    assert.ok(await page.locator('.workspace').innerText());
    assert.deepEqual(errors.splice(0),[]);
    console.log('PASS',name);
   }catch(e){console.log('FAIL',name,e.message.slice(0,245),errors.splice(0),(await page.locator('body').innerText()).slice(0,190));process.exitCode=1;await page.reload();await wait()}
 }
 await check('自选股票',async()=>{
   await page.getByPlaceholder('输入 6 位代码').fill('12');
   await page.getByRole('button',{name:'搜索',exact:true}).click();
   await page.getByPlaceholder('输入 6 位代码').clear();
   await click('去复盘');await page.waitForURL('**/replay');
 });
 await check('复盘',async()=>{
   await page.locator('canvas').first().waitFor();
   await page.locator('.trade-qty-field input').fill('100');
   await click('记录买卖点');await click('撤销上一笔');await click('确认撤销');await wait();
   await text('撤销上一笔').waitFor({state:'hidden'});
 });
 await check('训练',async()=>{
   if(await text('继续训练').isVisible())await click('继续训练');else await click('随机抽取并开始盲测');
   await click('观望并进入下一天');await wait();await click('提前结束');await click('结束并揭晓');await visible('训练回顾');
 });
 await check('交易计算器',async()=>{
   await click('做 T');await click('涨跌幅');
   const inputs=page.locator('.calculator-input-grid input');
   await inputs.nth(0).fill('10');await inputs.nth(1).fill('11');await inputs.nth(1).blur();
   await visible('10.00%');await click('平均价格');await click('利润成本');await visible('输入参数');
 });
 await check('交易统计',async()=>{for(const s of ['资金与风险','结算记录','交易概览']){await click(s);await wait()}});
 await check('交易笔记',async()=>{
   await click('实盘笔记');
   const pages=page.getByRole('navigation',{name:'笔记分页'});
   if(await pages.isVisible()){
     const cards=page.locator('.notes-card');
     assert.equal(await cards.count(),25);
     const first=await cards.evaluateAll(nodes=>nodes.map(n=>n.dataset.entryId));
     const response=page.waitForResponse(r=>{
       const url=new URL(r.url());
       return url.pathname==='/api/notes/journal-entries' && url.searchParams.get('offset')==='25'
          && url.searchParams.get('limit')==='26';
     });
     await pages.getByText('下一页').click();
     const second=await (await response).json();
     await visible('第 2 页');
     await cards.first().waitFor();
     const ids=await cards.evaluateAll(nodes=>nodes.map(n=>n.dataset.entryId));
     assert.deepEqual(ids,second.slice(0,25).map(row=>String(row.id)));
     assert.ok(ids.every(id=>!first.includes(id)));
     console.log('PASS journal page IDs and offset');
   }
   await click('新建笔记');await visible('新建实盘笔记');
   const value='QA'+Date.now();
   await page.locator('label').filter({hasText:'标的'}).locator('input').last().fill(value);
   await page.locator('.notes-modal-reason-field textarea').fill(value);
   await click('保存');await wait();
   const filtered=page.waitForResponse(r=>{
     const url=new URL(r.url());
     return url.pathname==='/api/notes/journal-entries' && url.searchParams.get('search')===value
       && url.searchParams.get('offset')==='0';
   });
   await page.getByLabel('搜索实盘笔记').fill(value);
   assert.equal((await (await filtered).json()).length,1);
   await page.locator('.notes-card').filter({hasText:value}).first().waitFor();
   assert.equal(await page.locator('.notes-card').count(),1);
 });
 await check('业务中心',async()=>{
   await visible('逐笔对账');await click('训练分析');await visible('错题本');await click('笔记管理');
   await click('历史版本');await wait();await click('关联与附件');await visible('Markdown 文件');
   await click('行情维护');await visible('增量同步');
 });
 await check('系统设置',async()=>{
   await visible('模拟账户');await visible('数据源与复权');await visible('费率模板');
   const token=page.getByPlaceholder('本地保存，后续接入 Tushare 时使用');
   await token.fill('qa-local');await page.reload();await wait();assert.equal(await token.inputValue(),'qa-local');
 });
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
