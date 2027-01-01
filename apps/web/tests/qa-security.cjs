// Auth-only production smoke test. No connection to a business database is needed.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const origin = "http://127.0.0.1:18002";
  const password = process.env.STOCK_SIM_PASSWORD;
  assert.ok(password && process.env.APP_ENV === "production");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const guest = await browser.newPage();
    const challenge = await guest.request.get(origin + "/api/access");
    assert.equal(challenge.status(), 401);
    assert.match(challenge.headers()["www-authenticate"], /Basic/);
    const user = await browser.newPage({ httpCredentials: { origin, username: "admin", password } });
    const page = await user.goto(origin + "/api/access");
    assert.equal(page.status(), 200);
    assert.equal(page.headers()["x-frame-options"], "DENY");
    assert.equal(page.headers()["cache-control"], "no-store");
    for (const route of ["/docs", "/openapi.json", "/redoc"]) {
      const response = await user.goto(origin + route);
      assert.equal(response.status(), 404);
    }
    console.log("PASS production access challenge, authenticated Chrome navigation and disabled docs");
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e.message); process.exitCode=1; });
