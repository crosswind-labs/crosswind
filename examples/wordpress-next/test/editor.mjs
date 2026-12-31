import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { until } from "../scripts/process.mjs";

// Exercise the registered editor script, block serialization, REST save and
// shutdown notification once. Subsequent saves use the WordPress PHP API.
export async function insertHero(browser, site) {
  const origin = site.env.CROSSWIND_CMS_URL;
  const [{ id }] = await (
    await fetch(origin + "/wp-json/wp/v2/pages?slug=coast&_fields=id")
  ).json();
  const before = await site.status();
  const page = await browser.newPage();
  try {
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    await page.goto(origin + "/wp-login.php");
    await page.locator("#user_login").fill("editor");
    await page
      .locator("#user_pass")
      .fill((await readFile(site.dir + "/editor-password", "utf8")).trim());
    await Promise.all([page.waitForURL(origin + "/wp-admin/"), page.locator("#wp-submit").click()]);
    await page.goto(origin + "/wp-admin/post.php?post=" + id + "&action=edit");
    await page.waitForFunction(
      () =>
        window.wp?.blocks?.getBlockType("field/hero") &&
        wp.data.select("core/block-editor")?.getBlocks()[0]?.name === "field/note",
    );
    const saved = await page.evaluate(async () => {
      const block = wp.blocks.createBlock("field/hero", {
        text: "Walk the coast",
        className: "lg:py-24",
      });
      wp.data.dispatch("core/block-editor").insertBlocks([block], 0);
      await wp.data.dispatch("core/editor").savePost();
      return wp.data.select("core/editor").didPostSaveRequestSucceed();
    });
    assert.equal(saved, true, "WordPress saved the editor's Hero");
    await until(async () => {
      const current = await site.status();
      return current.sequence > before.sequence && !current.pending;
    }, "the WordPress save notification");
  } finally {
    await page.close();
  }
}
