const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const base = process.env.QA_PREVIEW ? "http://127.0.0.1:14173" : "http://127.0.0.1:15173";
(async () => {
  const browser = await chromium.launch({channel:"chrome"});
  try {
    const page = await browser.newPage({deviceScaleFactor:0.65});
    assert.equal((await page.request.get(base+"/api/qa/isolated")).ok(),true);
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    const out = process.env.QA_SHOTS;
    if(out) fs.mkdirSync(out,{recursive:true});
    for(const route of ["replay","business","watchlist","stats","settings","training","notes","calculators"]){
      await page.setViewportSize({width:1440,height:900});
      await page.goto(base+"/"+route,{waitUntil:"networkidle"});
      if(route==="replay") console.log("Initial replay JS bytes",await page.evaluate(()=>{
        const scripts=performance.getEntriesByType("resource").filter(x=>new URL(x.name).pathname.endsWith(".js"));
        return {encoded:scripts.reduce((n,s)=>n+s.encodedBodySize,0),decoded:scripts.reduce((n,s)=>n+s.decodedBodySize,0)};
      }));
      for(const [width,height] of [[1440,900],[1024,768],[390,844],[360,740]]){
        await page.setViewportSize({width,height});
        await page.waitForTimeout(180);
        const issues=await page.evaluate(()=>{
          const bad=[];
          for(const el of document.querySelectorAll("html,.workspace,.icon-rail,.panel,.topbar,.replay-page,.trade-column,.chart-toolbar,.biz-row,.chart-meta,.calculator-page-header,.tr-lobby")){
            if(el.clientWidth && el.scrollWidth>el.clientWidth+3 && getComputedStyle(el).overflowX!=="auto") bad.push([el.className||el.nodeName,el.scrollWidth-el.clientWidth]);
          }
          const form=document.querySelector(".calculator-form:not(.t-calculator-form)");
          if(form && innerWidth<=1024 && form.firstElementChild.clientWidth<form.clientWidth*0.9)bad.push("calculator panel squeezed");
          if(innerWidth<=720){
            for(const el of document.querySelectorAll(".notes-filters,.notes-summary-grid,.calculator-input-grid")){
              const style=getComputedStyle(el);
              if(style.display==="grid" && style.gridTemplateColumns.split(" ").length>1)bad.push(["mobile columns",el.className,style.gridTemplateColumns]);
            }
          }
          if(document.querySelectorAll("nav[aria-label=主导航] button").length!==8) bad.push("nav");
          if(!document.querySelector(".workspace")?.innerText.trim())bad.push("empty");
          if(document.querySelector(".workspace>.load-state")) bad.push("route did not load");
          for(const button of document.querySelectorAll('nav[aria-label=主导航] button')){
            const rect=button.getBoundingClientRect();
            if(rect.width<32||rect.right>innerWidth||rect.left<0)bad.push("navigation clipped");
          }
          return bad;
        });
        if(issues.length)errors.push([route,width,issues]);
        if(out && width!==360)await page.screenshot({path:out+"/"+route+width+".png"});
      }
    }
    await page.goto(base+"/business",{waitUntil:"networkidle"});
    const click = name=>page.getByRole("button",{name,exact:true}).first().click({timeout:4500});
    await click("新建账户");
    const dialog=page.getByRole("dialog",{name:"新建模拟账户"});
    await dialog.waitFor({timeout:4500});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden",timeout:4500});
    await click("复盘");
    await click("下单");
    await page.locator(".order-preview").waitFor({timeout:4500});
    assert.ok(await page.locator(".trade-panel").evaluate(el=>el.getBoundingClientRect().top<innerHeight));
    await click("行情");
    await page.setViewportSize({width:1440,height:900});
    const chart=page.locator(".chart-panel");
    const before=(await chart.boundingBox()).width;
    await click("放大图表");
    assert.ok((await chart.boundingBox()).width>before);
    await click("显示记录");
    await page.route("**/api/business/accounts",r=>r.fulfill({status:503,json:{detail:"QA"}}),{times:1});
    await click("业务中心");
    await click("重新加载");
    await page.getByLabel("当前模拟账户").waitFor({timeout:4500});
    for(const [name,url,after] of [
      ["交易统计","**/api/stats/summary*",".stats-grid"],
      ["自选股票","**/api/watchlist",".stock-row"]
    ]){
      await page.route(url,r=>r.fulfill({status:503,json:{detail:"QA"}}),{times:1});
      await click(name);
      await click("重新加载");
      await page.locator(after).first().waitFor({timeout:4500});
    }
    await page.setViewportSize({width:390,height:844});
    await click("交易笔记");
    await page.getByText("操作规则/总结笔记",{exact:true}).first().click({timeout:4500});
    await page.locator(".kb-shell").waitFor({timeout:4500});
    await page.waitForLoadState("networkidle");
    if(out)await page.screenshot({path:out+"/knowledge.png"});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log("PASS modal, mobile navigation, chart focus and failed request recovery");
    console.log(JSON.stringify(errors)); assert.equal(errors.length,0);
  } finally {await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
