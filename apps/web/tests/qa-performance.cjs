// Cold production entry and repeated chart pointer sweeps. Run against the QA preview only.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
(async()=>{
  const browser=await chromium.launch({channel:"chrome"});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const base="http://127.0.0.1:14173";
    assert.deepEqual(await (await page.request.get(base+"/api/qa/isolated")).json(),{isolated:true});
    const client=await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(base+"/replay",{waitUntil:"networkidle"});
    const chart=page.locator(".kline-chart");
    await chart.waitFor({timeout:5000});
    console.log("JS/CSS",await page.evaluate(()=>[".js",".css"].map(ext=>performance.getEntriesByType("resource")
      .filter(e=>new URL(e.name).pathname.endsWith(ext)).reduce((s,e)=>s+e.decodedBodySize,0))));
    const rect=await chart.boundingBox();
    const metrics=async()=>Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map(m=>[m.name,m.value]));
    const times=[];
    for(let i=0;i<3;i++){
      const before=await metrics();
      await page.mouse.move(rect.x+65,rect.y+140);
      await page.mouse.move(rect.x+rect.width-100,rect.y+165,{steps:60});
      await page.waitForTimeout(90);
      const after=await metrics();
      times.push(Math.round((after.ScriptDuration-before.ScriptDuration)*1000));
      assert.ok(await page.locator('[aria-label="光标行情"] .quote-summary-price').isVisible());
    }
    console.log("60 moves, script ms",times);
    await page.mouse.move(5,5);
    await page.locator('[aria-label="光标行情"].quote-summary--empty').waitFor({timeout:3000});
    const day=page.locator(".order-date");
    const start=await day.innerText();
    await page.getByLabel("下一天",{exact:true}).click();
    await page.waitForFunction(d=>document.querySelector(".order-date")?.textContent!==d,start,{timeout:3000});
    await page.getByLabel("上一天",{exact:true}).click();
    await page.waitForFunction(d=>document.querySelector(".order-date")?.textContent===d,start,{timeout:3000});
    for(const period of ["周K","月K","日K"]){
      await page.getByRole("tab",{name:period,exact:true}).click({timeout:2500});
      await chart.locator("canvas").first().waitFor();
    }
    const settings=page.getByRole("button",{name:"图表设置"});
    await settings.click();
    const grid=page.getByRole("checkbox",{name:"网格线"});
    const checked=await grid.isChecked();
    await grid.click();
    assert.equal(await grid.isChecked(),!checked);
    await grid.click();
    await settings.click();
    await chart.locator("canvas").first().waitFor();
    const trigger=await page.locator(".calendar-trigger").boundingBox();
    await page.getByRole("button",{name:"选择复盘日",exact:true}).click({timeout:4000});
    await page.locator(".replay-day-picker-popup:visible").first().waitFor({timeout:5000});
    await page.keyboard.press("Escape");
    await page.locator(".replay-day-picker-popup:visible").first().waitFor({state:"hidden",timeout:3000});
    const picker=await page.locator(".replay-day-picker-input").boundingBox();
    assert.ok(Math.abs(picker.width-trigger.width)<2 && Math.abs(picker.height-trigger.height)<2,
      JSON.stringify({trigger,picker}));
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1});
