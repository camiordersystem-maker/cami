import assert from "node:assert/strict";

const origin = "https://cami-order-system-staging.cami-order-system.workers.dev";
const endpoint = "/api/admin/audit-logs";

// Supply a dedicated staging superadmin Playwright page, never a stored session.
export async function checkAudit(page, { injectFailure = true } = {}) {
  assert.equal(new URL(page.url()).origin, origin);
  const memo = new Map();
  let fail = injectFailure;
  const intercept = async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== "GET") return route.abort();
    if (url.pathname !== endpoint) return route.continue();
    if (fail) {
      fail = false;
      return route.abort("failed");
    }
    // Replay identical GETs in this test only. Each distinct filter goes online.
    if (!memo.has(url.href)) {
      const response = await route.fetch({ maxRedirects: 0 });
      if (!response.ok()) return route.fulfill({ response });
      memo.set(url.href, await response.json());
    }
    return route.fulfill({ json: memo.get(url.href) });
  };
  await page.route("**/*", intercept);
  try {
    const options = { timeout: 30000 };
    const taps = page.locator("main button[title='この対象IDで絞り込む']");
    const click = async (button, predicate) => {
      const [res] = await Promise.all([
        page.waitForResponse(r => {
          const url = new URL(r.url());
          return url.pathname === endpoint && predicate(url.searchParams);
        }, options),
        button.tap(options)
      ]);
      assert.equal(res.status(), 200);
      await res.finished();
      return (await res.json()).data;
    };
    await page.goto(origin + "/admin/audit-logs", { waitUntil: "domcontentloaded", timeout: 45000 });
    if (injectFailure) {
      const retry = page.getByRole("button", { name: "再読み込み" });
      await retry.waitFor(options);
      assert.equal(await page.getByText("該当する記録がありません").isVisible(), false);
      await click(retry, p => p.get("page") === "1");
      console.log("audit recovery PASS");
    }
    await taps.first().waitFor(options);
    const total = await taps.count();
    assert(total > 0);
    const first = [...memo.values()][0].data;
    const ids = first.items.filter(x => x.targetId).map(x => x.targetId);
    assert.equal(ids.length, total);
    const named = name => page.getByRole("button", { name });
    for (let i = 0; i < total; i++) {
      const filtered = await click(taps.nth(i), p => p.get("targetId") === ids[i]);
      assert(filtered.items.length && filtered.items.every(x => x.targetId === ids[i]));
      await taps.first().waitFor(options);
      await click(named("条件クリア"), p => !p.has("targetId"));
      await taps.nth(total - 1).waitFor(options);
      if ((i+1)%10===0) console.log("audit filters", i+1);
    }
    if (first.hasMore) {
      await click(named("次へ"), p => p.get("page") === "2");
      await click(named("前へ"), p => p.get("page") === "1");
    }
    console.log("audit PASS", total, "filters", memo.size, "distinct reads");
  } finally {
    await page.unroute("**/*", intercept);
    memo.clear();
  }
}
