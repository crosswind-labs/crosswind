import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function asset(url) {
  const response = await fetch(url, { redirect: "error" });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/css/);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = digest(bytes);
  assert.ok(url.endsWith("/" + hash + ".css"), "The stylesheet bytes match the URL");
  return { hash, bytes };
}

export async function view(
  page,
  site,
  { slug = "coast", title, hero = true, retained = false, revision },
) {
  const response = await page.goto(site.url + "/" + slug, { waitUntil: "load" });
  assert.equal(response.status(), 200);
  const main = page.locator("main");
  assert.equal(await main.getAttribute("data-build"), site.id, "The deployment stayed fixed");
  assert.equal(await main.getAttribute("data-retained"), String(retained));
  assert.equal(await main.getAttribute("data-revision"), revision);
  assert.equal(await page.locator("h1").textContent(), title);
  const href = await page.locator('link[rel="stylesheet"]').getAttribute("href");
  assert.ok(
    href.startsWith(site.release ? "/crosswind-assets/" + site.release + "/" : "/source/"),
    href,
  );
  const css = await asset(site.url + href);
  assert.equal(await page.locator("[data-hero]").count(), hero ? 1 : 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  return { ...css, href };
}

export async function responsive(browser, site, expected) {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      viewport: { width, height: 960 },
    });
    try {
      await view(page, site, expected);
      const hero = page.locator("[data-hero]");
      const layout = await hero.evaluate((node) => {
        const css = getComputedStyle(node);
        return [
          css.paddingTop,
          css.paddingBottom,
          css.display,
          css.gridTemplateColumns.split(" ").length,
        ];
      });
      const space = width === 390 ? "40px" : "96px";
      assert.deepEqual(layout, [space, space, "grid", width === 390 ? 1 : 2]);
      const action = page.locator("[data-action]");
      const color = () => action.evaluate((node) => getComputedStyle(node).backgroundColor);
      const resting = await color();
      await action.hover();
      assert.notEqual(await color(), resting);
      const disabled = page.getByRole("button", { name: "Map offline" });
      assert.equal(await disabled.isDisabled(), true);
      assert.equal(await disabled.evaluate((node) => getComputedStyle(node).opacity), "0.4");
      if (process.env.FIELD_SCREENSHOTS)
        await page.screenshot({
          path: process.env.FIELD_SCREENSHOTS + "/" + width + ".png",
          fullPage: true,
        });
      await Promise.all([page.waitForURL(site.url + "/grove"), action.click()]);
      assert.equal(await page.locator("main").getAttribute("data-build"), site.id);
      assert.equal(
        await page.locator("main").evaluate((node) => getComputedStyle(node).minHeight),
        "960px",
      );
    } finally {
      await page.close();
    }
  }
}
