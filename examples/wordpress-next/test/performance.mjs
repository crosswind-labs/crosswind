// Local measurements only. Keep correctness assertions independent of the
// machine's speed. Reporting a lower latency never excuses a stale response.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { ThreadCompiler } from "@crosswindcss/host";
import { lab, fixture } from "../scripts/lab.mjs";

const now = () => performance.now();
const calls = [];
const compile = ThreadCompiler.prototype.compile;
ThreadCompiler.prototype.compile = async function (...args) {
  const start = now();
  const result = await compile.apply(this, args);
  calls.push(now() - start);
  return result;
};

function percentiles(samples) {
  const values = samples.filter(Number.isFinite).sort((a, b) => a - b);
  const n = values.length;
  if (!n) return { n };
  const median = (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2;
  return {
    n,
    p50: +median.toFixed(1),
    p95: +values[Math.ceil(n * 0.95) - 1].toFixed(1),
  };
}

async function page(target, title) {
  const start = now();
  const response = await fetch(target.url + "/coast", {
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  const ttfb = now() - start;
  const html = await response.text();
  const elapsed = now() - start;
  assert.equal(response.status, 200);
  assert.ok(html.includes(title) && html.includes('data-build="' + target.id + '"'));
  const href = html.match(/href="(\/(?:source|crosswind-assets)\/[^"]+\.css)"/)?.[1];
  assert.ok(href);
  return { href, ttfb, elapsed };
}

async function profile(site) {
  const paired = await site.publish("paired", site.live);
  const source = await site.deploy("source", site.source);
  const reads = { paired: [], source: [] };
  const log = site.root + "/.requests";
  const off = site.root + "/.source-mode";
  await writeFile(
    site.root + "/wp-content/mu-plugins/measure.php",
    "<?php if (PHP_SAPI !== 'cli') file_put_contents(ABSPATH . '.requests', $_SERVER['REQUEST_METHOD'].' '.parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH).PHP_EOL, FILE_APPEND | LOCK_EX);",
  );
  const routes = {};
  let href;
  for (let i = 0; i < 46; i++) {
    for (const mode of i % 2 ? ["paired", "source"] : ["source", "paired"]) {
      if (mode === "source") await writeFile(off, "");
      else await rm(off, { force: true });
      if (i === 8) await writeFile(log, "");
      const result = await page(mode === "source" ? source : paired, fixture.coast.title);
      if (mode === "paired") href = result.href;
      if (i >= 6) reads[mode].push({ ttfb: result.ttfb, html: result.elapsed });
      if (i === 8) {
        routes[mode] = (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .map((path) => path.replace(paired.release, "RELEASE"));
        assert.equal(routes[mode].length, 1, mode + " must make one WordPress request");
      }
    }
  }
  await rm(off, { force: true });
  await source.stop();
  const edits = { title: [], layout: [] };
  let hero = false;
  for (let i = 0; i < 22; i++) {
    for (const mode of ["title", "layout"]) {
      const title = "Test " + mode + " " + i;
      if (mode === "layout") hero = !hero;
      const blocks = [
        ...(hero
          ? [
              {
                name: "field/hero",
                text: "Walk the coast",
                spacing: "lg:py-24",
              },
            ]
          : []),
        ...fixture.coast.blocks,
      ];
      const before = await site.latest(paired.release);
      const count = calls.length;
      const start = now();
      await site.save({ coast: { title, blocks } });
      const wrote = now() - start;
      for (;;) {
        const job = await site.latest(paired.release);
        if (
          job.id !== before.id &&
          job.status === "succeeded" &&
          job.delivery.status === "acknowledged"
        )
          break;
        if (job.id !== before.id && job.status === "failed") throw Error(job.error);
        if (now() - start > 8000) throw Error("No delivery acknowledgement");
        await delay(12);
      }
      const ack = now() - start;
      const result = await page(paired, title);
      const correctHTML = now() - start;
      assert.equal(result.href === href, mode === "title");
      href = result.href;
      const css = await fetch(paired.url + href, {
        signal: AbortSignal.timeout(8000),
      });
      assert.equal(css.status, 200);
      const hash = createHash("sha256")
        .update(Buffer.from(await css.arrayBuffer()))
        .digest("hex");
      assert.ok(href.endsWith(hash + ".css"));
      const checks = now() - start;
      const passes = calls.length - count;
      if (i >= 2)
        edits[mode].push({
          wrote,
          ack,
          correctHTML,
          checks,
          passes,
          compile: calls[count],
        });
    }
  }
  await site.save(fixture);
  await site.wait(paired.release);
  const samples = { ...reads, ...edits };
  const timings = Object.fromEntries(
    Object.entries(samples).map(([mode, rows]) => [
      mode,
      Object.fromEntries(
        Object.keys(rows[0]).map((key) => [key, percentiles(rows.map((row) => row[key]))]),
      ),
    ]),
  );
  await mkdir("test-results", { recursive: true });
  await writeFile(
    "test-results/performance.json",
    JSON.stringify({ timeUnit: "ms", routes, timings, samples }, null, 2) + "\n",
  );
  console.log({ routes });
  console.table(
    Object.fromEntries(
      Object.entries(timings).flatMap(([mode, result]) =>
        Object.entries(result).map(([key, value]) => [mode + " " + key, value]),
      ),
    ),
  );
  assert.ok(
    edits.title.every((row) => row.passes === 0),
    "A prose edit invoked the compiler",
  );
  assert.ok(
    edits.layout.every((row) => row.passes === 1),
    "A changed selection must compile once",
  );
}

try {
  await lab(profile);
} finally {
  ThreadCompiler.prototype.compile = compile;
}
