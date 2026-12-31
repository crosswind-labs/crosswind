import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { RevalidationWebhook } from "@crosswindcss/publisher/webhook";
import { lab, fixture } from "../scripts/lab.mjs";
import { until } from "../scripts/process.mjs";
import { asset, view, responsive } from "./browser.mjs";
import { createWordPressDelivery } from "@crosswindcss/cloud/delivery";
import { cutover } from "../scripts/cutover.mjs";
import { interactiveDemo } from "./demo.mjs";
import { insertHero } from "./editor.mjs";
import { traffic } from "./traffic.mjs";
import { receiver } from "./receipts.mjs";

const hero = (slug, title = fixture[slug].title) => ({
  title,
  blocks: [
    { name: "field/hero", text: "Walk the coast", spacing: "lg:py-24" },
    ...fixture[slug].blocks,
  ],
});
const evidence = [];
await mkdir("test-results", { recursive: true });
const report = async (passed) =>
  writeFile("test-results/proof.json", JSON.stringify({ passed, evidence }, null, 2) + "\n");
await report(false);
await lab(async (site) => {
  const { env, root } = site;
  await copyFile("test/interrupt.php", root + "/wp-content/mu-plugins/interrupt.php");
  const browser = await chromium.launch();
  const proxy = await traffic();
  const witness = await receiver(env.CROSSWIND_CATALOG_TOKEN);
  const other = await receiver(env.CROSSWIND_CATALOG_TOKEN);
  try {
    const a = await site.publish("a", site.live, true, [witness.url, other.url]);
    proxy.route(a);
    const page = await browser.newPage({ javaScriptEnabled: false });
    const catalog = (target = a) => site.inspect("/manifest?release=" + target.release);
    const revision = async () => "managed-" + (await site.status()).sequence;
    const record = async (action, target = a, observed = {}) => {
      const state = await site.state(target.release);
      const job = state.jobs[0];
      const entry = {
        action,
        build: target.id,
        release: target.release,
        revision: await revision(),
        job: job.id,
        status: job.status,
        acknowledged: job.delivery.acknowledged.length,
        outstanding: job.delivery.outstanding.length,
        hash: state.manifest?.hash,
        ...observed,
      };
      evidence.push(entry);
      await report(false);
      console.log("✓", action, entry.revision, entry.hash?.slice(0, 10) ?? entry.status);
      return state;
    };
    const ready = async (target = a) => {
      const current = await site.wait(target.release);
      const status = await site.status();
      assert.equal(status.pending, false);
      assert.equal(current.manifest.contentRevision, "managed-" + status.sequence);
      return current;
    };
    const change = async (updates, target = a) => {
      await site.save(updates);
      return ready(target);
    };
    const check = async (title, options = {}, target = a) =>
      view(page, target, { title, revision: await revision(), ...options });
    const failed = (target) =>
      until(async () => {
        const job = await site.latest(target.release);
        return job?.status === "failed" && job;
      }, "failed publication");

    await writeFile(root + "/.page-reads", "");
    const initial = await check(fixture.coast.title, { hero: false });
    const reads = (await readFile(root + "/.page-reads", "utf8")).trim().split("\n");
    await rm(root + "/.page-reads");
    assert.deepEqual(reads, [`POST /crosswind/catalog/delivery/${a.release}/page`]);
    const baseline = await catalog();
    const unsigned = (body) => fetch(a.url + "/api/crosswind", { method: "POST", body });
    assert.equal((await unsigned("{}")).status, 401);
    assert.equal((await unsigned("x".repeat(2049))).status, 413);
    assert.deepEqual(await catalog(), baseline);
    assert.ok(!initial.bytes.includes("lg\\:py-24"));
    await record("Fresh WordPress install", a, { pageRequests: reads.length });
    const start = performance.now();
    await insertHero(browser, site);
    await ready();
    const elapsedMs = Math.round(performance.now() - start);
    const first = await check(fixture.coast.title);
    assert.notEqual(first.hash, initial.hash);
    assert.ok(first.bytes.includes("lg\\:py-24"));
    const inventory = await site.inspect("");
    assert.equal(inventory.documents.length, 3);
    assert.ok(
      inventory.documents.some(
        (doc) => doc.blocks.includes("field/hero") && doc.candidates.includes("lg:py-24"),
      ),
    );
    assert.ok(!JSON.stringify(inventory).includes(fixture.coast.title));
    await responsive(browser, a, { title: fixture.coast.title, revision: await revision() });
    await record("Saved Hero in the WordPress editor without a frontend build", a, {
      elapsedMs,
      widths: [390, 1280],
      javaScript: false,
    });

    const title = "The tide is turning";
    const beforeTitle = await revision();
    await change({ coast: hero("coast", title) });
    assert.notEqual(await revision(), beforeTitle);
    assert.equal((await check(title)).href, first.href);
    await record("Title changed with the same CSS URL");

    await change({ grove: hero("grove") });
    assert.equal((await check(fixture.grove.title, { slug: "grove" })).hash, first.hash);
    await change({ coast: fixture.coast });
    assert.equal((await check(fixture.coast.title, { hero: false })).hash, first.hash);
    await record("Kept shared rules for the grove");
    // Pause a repeat publish between the revision check and the database write.
    // The editor removes the last Hero while the first writer is still running.
    const beforeRemoval = await catalog();
    await writeFile(root + "/.hold-write", "");
    const delayed = fetch(env.CROSSWIND_CMS_URL + "/wp-json/crosswind/catalog/manifest", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Crosswind-Token": env.CROSSWIND_CATALOG_TOKEN,
      },
      body: JSON.stringify({ ...beforeRemoval, builtAt: new Date().toISOString() }),
    });
    let winner;
    try {
      await until(
        () => readFile(root + "/.write-started").then(() => true, () => false),
        "in-flight WordPress publication",
        5000,
      );
      await change({ grove: fixture.grove });
      winner = await catalog();
      assert.notEqual(winner.hash, beforeRemoval.hash);
    } finally {
      await writeFile(root + "/.resume-write", "");
    }
    const delayedStatus = (await delayed).status;
    assert.equal(delayedStatus, 409);
    assert.deepEqual(await catalog(), winner);
    assert.equal((await site.state(a.release)).ready, true);
    assert.deepEqual(
      (await check(fixture.grove.title, { slug: "grove", hero: false })).bytes,
      initial.bytes,
    );
    await record("Dropped the last Hero and rejected an in-flight overwrite", a, { delayedStatus });
    await change({ coast: hero("coast", title) });
    assert.deepEqual((await check(title)).bytes, first.bytes);
    await record("Restored byte-identical CSS");

    // WordPress keeps both changes while Host is unreachable. Send the first
    // revision's manifest after recovery to exercise the late-write guard.
    const prior = await catalog();
    const latestTitle = "The second tide";
    await site.pause();
    await site.save({ coast: fixture.coast });
    const missed = await revision();
    await site.save({ coast: hero("coast", latestTitle) });
    assert.notEqual(await revision(), missed);
    assert.equal((await site.status()).pending, true);
    const retained = await check(title, { retained: true, revision: prior.contentRevision });
    assert.equal(retained.hash, prior.hash);
    const coldStart = performance.now();
    const cold = await fetch(a.url + "/ridge", { signal: AbortSignal.timeout(3000) });
    assert.equal(cold.status, 503);
    assert.match(cold.headers.get("retry-after"), /^[1-9]/);
    assert.match(cold.headers.get("cache-control"), /no-store/);
    const coldMs = Math.round(performance.now() - coldStart);
    await site.resume();
    await site.wp("retry");
    await ready();
    assert.equal((await check(latestTitle)).hash, first.hash);
    const recovered = await catalog();
    const late = await fetch(env.CROSSWIND_CMS_URL + "/wp-json/crosswind/catalog/manifest", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Crosswind-Token": env.CROSSWIND_CATALOG_TOKEN,
      },
      body: JSON.stringify({ ...baseline, contentRevision: missed }),
    });
    assert.equal(late.status, 409);
    assert.deepEqual(await catalog(), recovered);
    await record("Recovered the latest of two saves and rejected the late write", a, {
      retained: prior.contentRevision,
      missed,
      coldMs,
      coldStatus: cold.status,
      lateStatus: late.status,
    });

    await writeFile(root + "/.edit-during-read", "");
    const interrupted = await fetch(env.CROSSWIND_CMS_URL + "/wp-json/field/v1/pages/coast");
    assert.equal(interrupted.status, 409);
    await until(async () => !(await site.status()).pending, "outbox after interrupted read");
    await ready();
    await check("Saved while reading");
    await record("Rejected an edit during a page read");
    await change({ coast: { ...fixture.coast, status: "private" } });
    assert.equal((await fetch(a.url + "/coast")).status, 404);
    await change({ coast: hero("coast", latestTitle) });
    await check(latestTitle);
    await record("Revoked a retained public page while private");

    const delivery = createWordPressDelivery({
      scope: {
        org: env.CROSSWIND_ORG,
        site: env.CROSSWIND_SITE,
        environment: env.CROSSWIND_ENVIRONMENT,
      },
      release: a.release,
      cmsUrl: env.CROSSWIND_CMS_URL,
      assetOrigin: env.CROSSWIND_ASSET_ORIGIN,
      notificationSecret: env.CROSSWIND_NOTIFICATION_SECRET,
      allowLocalHttp: true,
      siteId: 1,
    });
    for (const [fault, reason] of [
      ["mime", /CSS content type/],
      ["hash", /does not match the published manifest/],
    ]) {
      const before = await catalog();
      const mirror = (await delivery.read()).manifest;
      site.faults[fault] = true;
      await site.save({ coast: fixture.coast });
      const job = await failed(a);
      assert.match(job.error, /^Publish CSS and manifest:/);
      assert.match(job.error, reason);
      assert.deepEqual(await catalog(), before);
      assert.deepEqual((await delivery.read()).manifest, mirror);
      await check(latestTitle, { revision: before.contentRevision, retained: true });
      await record("Blocked invalid CSS " + fault, a, { stage: "publish", kept: mirror.hash });
      site.faults[fault] = false;
      await site.command("publish", {});
      await ready();
      await check(fixture.coast.title, { hero: false });
      await change({ coast: hero("coast", latestTitle) });
      await check(latestTitle);
    }

    const previous = (await delivery.read()).manifest;
    await writeFile(root + "/.mirror-offline", "");
    await site.save({ coast: fixture.coast });
    const stalled = await until(async () => {
      const job = await site.latest(a.release);
      return job?.published && job.error && job;
    }, "WordPress mirror outage");
    assert.match(stalled.error, /Refresh frontend:.*HTTP 503/);
    assert.equal((await catalog()).hash, initial.hash);
    assert.deepEqual((await delivery.read()).manifest, previous);
    await check(latestTitle, { revision: previous.contentRevision, retained: true });
    await record("Held the WordPress pointer after upstream publication", a, {
      stage: "mirror",
      kept: previous.hash,
    });
    await rm(root + "/.mirror-offline");
    await ready();
    await check(fixture.coast.title, { hero: false });
    assert.equal((await delivery.read()).manifest.hash, initial.hash);

    other.log.down = true;
    const receipts = witness.log.accepted.length;
    const accepted = other.log.accepted.length;
    await site.save({ coast: hero("coast") });
    const partial = await failed(a);
    assert.equal(partial.delivery.status, "failed");
    assert.deepEqual(partial.delivery.outstanding, [other.url]);
    assert.equal(witness.log.accepted.length, receipts + 1);
    assert.equal(other.log.accepted.length, accepted);
    await check(fixture.coast.title);
    await record("One receiver failed while the others refreshed");
    other.log.down = false;
    await site.command("retry", { job: partial.id });
    await ready();
    assert.equal(witness.log.accepted.length, receipts + 1);
    assert.equal(other.log.accepted.length, accepted + 1);
    await record("Retried only the outstanding receiver");

    const b = await site.publish("b", site.preview);
    assert.notEqual(b.id, a.id);
    assert.notEqual(b.release, a.release);
    const obsolete = (await ready(b)).jobs[0].id;
    const bothTitle = "At the waterline";
    await change({ coast: hero("coast", bothTitle) }, b);
    await ready();
    const candidate = async (target, job, title) => {
      const proof = await cutover(site, target, job, (revision) =>
        view(page, target, { title, revision }),
      );
      proxy.route(target);
      const observed = await view(page, proxy.live, { title, revision: proof.revision });
      assert.equal(observed.hash, proof.hash);
    };
    await assert.rejects(candidate(b, obsolete, bothTitle), /Obsolete publication/);
    await check(bothTitle, {}, proxy.live);
    assert.equal(proxy.live.id, a.id);
    const qualify = async (target, title) =>
      candidate(target, (await site.state(target.release)).jobs[0].id, title);
    await qualify(a, bothTitle);
    await qualify(b, bothTitle);
    const wrong = new RevalidationWebhook({
      url: a.url + "/api/crosswind",
      secret: env.CROSSWIND_CATALOG_TOKEN,
    });
    await assert.rejects(wrong.notify(await catalog(b)), /not serving release/);
    assert.equal((await asset(b.url + first.href)).hash, first.hash);
    await record("A rejected a valid signature for B");
    await record("B passed on its own receiver and rejected obsolete evidence", b);

    const newBlock = hero("coast", bothTitle);
    newBlock.blocks.push({ name: "field/aside", text: "Look for the red buoys." });
    await change({ coast: newBlock }, b);
    const blocker = await failed(a);
    await assert.rejects(
      candidate(a, blocker.id, bothTitle),
      /Unmapped WordPress block field\/aside in page \S+/,
    );
    assert.equal(proxy.live.id, b.id);
    await check(bothTitle, {}, proxy.live);
    assert.equal(await page.locator("aside").textContent(), "Look for the red buoys.");
    await record("Blocked rollback to A", a, { stage: "compile", block: "field/aside" });
    await record("Kept B serving the new block", b);
    await change({ coast: hero("coast") });
    await ready(b);
    await qualify(a, fixture.coast.title);
    await record("Verified rollback with the current inventory");

    // Leave the original document open through both source-only deployments.
    const tab = await browser.newPage({
      javaScriptEnabled: false,
      viewport: { width: 1280, height: 960 },
    });
    const old = await view(tab, proxy.live, {
      title: fixture.coast.title,
      revision: await revision(),
    });
    await site.pause();
    await writeFile(root + "/.source-mode", "");
    const sourceView = async (target, title, cache) => {
      const expected = { title, revision: "source" };
      proxy.route(target);
      const css = await view(page, proxy.live, expected);
      await responsive(browser, target, expected);
      await view(page, target, {
        slug: "ridge",
        title: fixture.ridge.title,
        hero: false,
        revision: "source",
      });
      assert.equal((await asset(proxy.live.url + old.href)).hash, old.hash);
      assert.equal(
        await tab.locator("[data-hero]").evaluate((node) => getComputedStyle(node).paddingTop),
        "96px",
      );
      evidence.push({
        action: "Source build with Host offline",
        cache,
        build: target.id,
        hash: css.hash,
        oldTab: old.hash,
        widths: [390, 1280],
        javaScript: false,
      });
      await report(false);
      return css;
    };
    const fresh = await site.deploy("source", site.source);
    const sourceCss = await sourceView(fresh, fixture.coast.title, "cold");
    const nativeTitle = "A morning at low tide";
    await site.save({ coast: hero("coast", nativeTitle) });
    assert.equal(await readFile(root + "/.revalidated", "utf8"), "ok");
    await view(page, fresh, { title: nativeTitle, revision: "source" });
    await fresh.stop();
    const warm = await site.deploy("source", site.source);
    assert.notEqual(fresh.id, warm.id);
    const rebuilt = await sourceView(warm, nativeTitle, "warm");
    assert.deepEqual(rebuilt.bytes, sourceCss.bytes);
    await warm.stop();
    console.log("✓ Cold and warm source builds, native revalidation and old tabs");

    await rm(root + "/.source-mode");
    await site.resume();
    await change(fixture);
    await ready(b);
    proxy.route(a);
    assert.deepEqual(
      (await check(fixture.coast.title, { hero: false }, proxy.live)).bytes,
      initial.bytes,
    );
    for (const target of [a, b]) {
      for (const [slug, data] of Object.entries(fixture)) {
        const restored = await check(data.title, { slug, hero: false }, target);
        assert.deepEqual(restored.bytes, initial.bytes);
      }
      assert.deepEqual((await asset(target.url + old.href)).bytes, old.bytes);
    }
    const health = await until(async () => {
      const res = await fetch(new URL("/status", env.CROSSWIND_WORKER_URL));
      const status = await res.json();
      return (
        status.ok &&
        ["queued", "running", "failed", "awaitingDelivery"].every((key) => status[key] === 0) &&
        status
      );
    }, "empty Host queues");
    assert.equal((await site.status()).pending, false);
    await record("Restored every fixture on both deployments", a, {
      pending: false,
      queued: health.queued,
      running: health.running,
      failed: health.failed,
      awaitingDelivery: health.awaitingDelivery,
    });
    await record("Verified the restored CSS and retained URLs", b);
  } finally {
    await Promise.all([browser.close(), witness.close(), other.close(), proxy.close()]);
  }
});
await interactiveDemo();
evidence.push({ action: "Opened the demo and removed its temporary site on Ctrl+C" });
console.log("✓ Demo startup and cleanup");
await report(true);
