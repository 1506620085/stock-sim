const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const base = "http://127.0.0.1:14173";
    const errors = [];
    for (const route of ["notes", "stats", "replay", "business"]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      assert.deepEqual(await (await page.request.get(base + "/api/qa/isolated")).json(), { isolated: true });
      page.on("pageerror", e => errors.push(e.message));
      let workers = 0;
      page.on("worker", () => workers++);
      await page.goto(base + "/" + route, { waitUntil: "networkidle" });
      const scripts = await page.evaluate(() => performance.getEntriesByType("resource")
        .filter(e => new URL(e.name).pathname.endsWith(".js"))
        .map(e => [new URL(e.name).pathname, e.decodedBodySize]));
      console.log(route, scripts.reduce((sum, [, bytes]) => sum + bytes, 0), "JS bytes");
      if (route === "notes") {
        assert.equal(await page.getByRole("tablist").first().evaluate(el => getComputedStyle(el).display), "flex");
        assert.ok(!scripts.some(([url]) => url.includes("KnowledgeBasePanel")));
        await page.getByText("操作规则/总结笔记", { exact: true }).click();
        await page.locator(".kb-shell").waitFor();
      } else if (route === "stats") {
        await page.locator(".stats-grid").waitFor();
        const count = Number(await page.locator(".stats-panel-tags .section-header span").first().innerText());
        if (!count) assert.ok(!scripts.some(([url]) => /TagDonutChart|installCanvasRenderer/.test(url)));
        assert.ok(!scripts.some(([url]) => url.includes("EquityChart")));
        // Add nonempty data only in this browser to exercise both lazy charts on an empty QA database.
        await page.route("**/api/stats/summary*", async route => {
          const response = await route.fetch();
          const data = await response.json();
          data.tag_stats = [{tag:"测试标签", count:2, pnl:12}];
          await route.fulfill({response, json:data});
        });
        await page.reload();
        await page.locator(".tag-donut-chart canvas").first().waitFor();
        await page.route("**/api/account/ledger/**", async route => {
          const response = await route.fetch();
          const data = await response.json();
          data.curve = [{day:"2025-01-06", equity:100001, drawdown:0}];
          await route.fulfill({response, json:data});
        });
        await page.getByText("资金与风险", { exact: true }).click();
        await page.locator(".ledger-chart canvas").first().waitFor();
      } else if (route === "replay") {
        const download = page.waitForEvent("download");
        await page.getByLabel("导出 Excel", { exact: true }).click();
        const file = await download;
        const buffer = await fs.readFile(await file.path());
        assert.equal(buffer.subarray(0, 2).toString(), "PK");
        await page.locator('input[type=file]').first().setInputFiles({
          name: file.suggestedFilename(), mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer
        });
        await page.getByText(/可见记录不能覆盖导入|Excel 中没有可导入|确认导入/).first().waitFor();
        assert.equal(workers, 2);
      } else {
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name:"导出 Excel", exact:true }).click();
        const file = await download;
        assert.match(file.suggestedFilename(), /^资金流水-/);
        const ExcelJS = require("exceljs");
        const book = new ExcelJS.Workbook();
        await book.xlsx.readFile(await file.path());
        assert.equal(book.getWorksheet("资金流水").getCell("A1").text, "日期");
        assert.equal(workers, 1);
      }
      console.log("PASS", route);
      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
