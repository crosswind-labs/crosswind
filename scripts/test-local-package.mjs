import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { installAdapter, packPackage } from "./fixtures/packages.mjs";

const root = await mkdtemp(join(tmpdir(), "crosswind-consumer-"));
const app = join(root, "example");
const bin = join(root, "node_modules/.bin/crosswind");
const scanner = process.env.TAILPACK_BIN || "tailpack";
const env = { ...process.env, TAILPACK_BIN: scanner, npm_config_offline: "true" };

async function inBrowser(chromium, url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      viewport: { width: 1280, height: 960 },
    });
    page.setDefaultTimeout(8000);
    const style = (selector, property) =>
      page.locator(selector).evaluate((element, key) => getComputedStyle(element)[key], property);
    const asset = () => page.locator("link[rel=stylesheet]").first().getAttribute("href");
    const build = () => page.locator(".lab > header code").textContent();
    const edit = async (action) => {
      const [response] = await Promise.all([
        page.waitForNavigation(),
        page.locator(`button[formaction$="/${action}"]`).click(),
      ]);
      assert.equal(response.status(), action === "rename" ? 422 : 200);
    };
    const visit = async (id) => {
      await page.locator(`#site a[href="/${id}"]`).click();
      await page.waitForURL(url + "/" + id);
    };
    const rule = async (key, expected) => {
      const row = page
        .locator(".proof > div")
        .filter({ has: page.getByText(key, { exact: true }) });
      assert.equal(await row.locator("small").textContent(), expected ? "included" : "absent");
    };
    await page.goto(url);
    const initial = await asset();
    const id = await build();
    assert.equal(await style("#site section", "display"), "grid");
    assert.equal(await style("#site button:disabled", "opacity"), "0.5");
    const button = '#site button[popovertarget="excerpt"]:not(#excerpt button)';
    const color = await style(button, "backgroundColor");
    await page.locator(button).hover();
    assert.notEqual(await style(button, "backgroundColor"), color);
    await rule("backdrop:blur-3xl", false);
    if (process.env.CROSSWIND_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.CROSSWIND_SCREENSHOTS, "desktop.png"),
        fullPage: true,
      });
    }
    await visit("about");
    await edit("hero");
    await visit("home");
    await edit("empty");
    await rule("hover:bg-blue-700", true);
    assert.match(await page.locator(".hint").textContent(), /on About/);
    await visit("about");
    await edit("spacing");
    assert.equal(await style("#spacing", "paddingTop"), "96px");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await style("#spacing", "paddingTop"), "0px");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    if (process.env.CROSSWIND_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.CROSSWIND_SCREENSHOTS, "mobile.png"),
        fullPage: true,
      });
    }
    const before = await asset();
    await edit("faq");
    await rule("hover:bg-blue-700", false);
    assert.notEqual(await asset(), before);
    assert.equal(await style("#site", "paddingTop"), "24px");
    await edit("undo");
    assert.equal(await asset(), before);
    await rule("hover:bg-blue-700", true);
    await edit("rename");
    assert.match(
      await page.getByRole("alert").textContent(),
      /about.*heroFeature.*src\/blocks.js.*last successful page/i,
    );
    assert.equal(await asset(), before);
    assert.equal(await style("#site section", "display"), "grid");
    assert.equal(await build(), id);
    await edit("reset");
    assert.equal(await asset(), initial);
    assert.equal((await fetch(url + "/home/empty", { method: "POST" })).status, 403);
  } finally {
    await browser.close();
  }
}

async function demo() {
  const { chromium } = createRequire(join(root, "package.json"))("playwright");
  if (process.argv.includes("--install-browser")) {
    execFileSync(
      process.execPath,
      ["node_modules/playwright/cli.js", "install", "--with-deps", "--only-shell", "chromium"],
      { cwd: root, stdio: "inherit" },
    );
  }
  // Even a completely missing scanner must not prevent CMS edits.
  const child = spawn(bin, ["demo", "--output", app, "--offline", "--json"], {
    cwd: root,
    env: { ...env, TAILPACK_BIN: join(root, "absent") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  try {
    const ready = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(45000) }),
      exited.then(([code]) => {
        throw Error(`Example exited before startup (${code}).`);
      }),
    ]);
    const event = JSON.parse(ready[0]);
    assert.equal(event.phase, "ready");
    await inBrowser(chromium, event.url);
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill("SIGTERM");
    await exited;
  }
  console.log(
    "Verified two pages without browser JavaScript, responsive CSS, removal, undo and failed edits.",
  );
}

function run(args, expected = 0) {
  const result = spawnSync(bin, [args[0], "--json", ...args.slice(1)], {
    cwd: app,
    encoding: "utf8",
    env,
    timeout: 30000,
  });
  assert.equal(
    result.status,
    expected,
    [args.join(" "), result.error, result.stderr, result.stdout].join("\n"),
  );
  return JSON.parse(result.stdout);
}

async function build() {
  const json = async (path) => JSON.parse(await readFile(join(app, path), "utf8"));
  const comparison = run(["check", "--compare"]);
  const { selected, allEntries, fullSource } = comparison.builds;
  assert.equal(selected.hash, allEntries.hash);
  assert.ok(selected.gzipBytes < fullSource.gzipBytes);
  assert.ok(comparison.removed.includes("backdrop:blur-3xl"));
  assert.deepEqual(
    (await json(".crosswind/catalog.json")).entries,
    (await json("catalog.json")).entries,
  );
  const page = run(["explain", "--page", "home"]).pages[0];
  assert.deepEqual(page.entries, ["hero", "shell"]);
  assert.ok(page.emitted.includes("hover:bg-blue-700"));
  const query = ["explain", "hover:bg-blue-700"];
  if (execFileSync(scanner, ["--help"], { encoding: "utf8" }).includes("explain")) {
    const trace = run(query);
    assert.equal(trace.pages[0].id, "home");
    assert.ok(trace.selectors[0].includes(":hover"));
    assert.equal(trace.origins.hero.origins[0].binding, "buttonStates.ready");
    assert.equal(comparison.fingerprint, (await json("catalog.json")).fingerprint);
  } else {
    assert.equal(run(query, 1).error.code, "CW_TAILPACK_VERSION");
  }

  const publish = ["build", "--output", "public/site.css"];
  assert.equal(run(publish).builds.selected.hash, selected.hash);
  const css = () => readFile(join(app, "public/site.css"), "utf8");
  const working = await css();
  assert.ok(working.includes("hover\\:bg-blue-700"));
  assert.ok(!working.includes("backdrop\\:blur-3xl"));
  assert.equal(run(["build", "--output", "src/app.css"], 1).error.code, "CW_OUTPUT_PATH");
  const preview = run([
    "preview",
    "--",
    process.execPath,
    "-e",
    "if (!require('fs').readFileSync(process.env.CROSSWIND_CSS,'utf8').includes('blue-700')) process.exit(3)",
  ]);
  assert.deepEqual(preview.routesChecked, []);
  assert.equal(
    run(["dev", "--", process.execPath, "-e", "console.log('app'); process.exit(7)"], 7).ok,
    true,
  );
  assert.equal(run(["dev", "--once"]).changed, false);

  await writeFile(
    join(app, "tailpack.json"),
    JSON.stringify({
      version: 1,
      entries: {
        shell: { path: "src/shell.js", exports: ["Shell"] },
        hero: { path: "src/components/index.js", exports: ["Hero"] },
        faq: { path: "src/components/index.js", exports: ["FAQ"] },
      },
    }),
  );
  await writeFile(
    join(app, "manual.mjs"),
    `export default {
    css: "./src/app.css", content: { fixture: "./content.json" }, catalog: "./tailpack.json",
    baseEntries: ["shell"], entries: { hero: "hero", faq: "faq" },
    async select() { return { entries: [], candidates: ["lg:py-24"] }; }
  };`,
  );
  const manual = run(["check", "--config", "manual.mjs", "--compare"]);
  assert.deepEqual(manual.entries, comparison.entries);
  assert.equal(manual.explicitCandidates, 1);
  assert.deepEqual(manual.unmatchedContent, []);
  const snapshot = await json("content.json");
  snapshot.documents[0].blocks = ["faq"];
  await writeFile(join(app, "content.json"), JSON.stringify(snapshot));
  const reduced = run(["check", "--compare"]);
  assert.deepEqual(reduced.excluded, ["hero"]);
  assert.deepEqual(reduced.entryChanges.removed, ["hero"]);
  assert.ok(reduced.builds.selected.bytes < reduced.builds.allEntries.bytes);
  await writeFile(
    join(app, "required.mjs"),
    `import config from "./crosswind.config.mjs";
    export default { ...config, required: ["hover:bg-blue-700"] };`,
  );
  assert.equal(run([...publish, "--config", "required.mjs"], 1).error.code, "CW_MISSING_RULE");
  snapshot.documents[0].blocks = ["heroFeature"];
  await writeFile(join(app, "content.json"), JSON.stringify(snapshot));
  assert.equal(run([...publish, "--compare"], 1).error.code, "CW_UNMAPPED_BLOCK");
  assert.equal(await css(), working);
  console.log(
    "Verified offline static CSS, both entry formats, comparison, attribution, preview and failure recovery.",
  );
}

async function types() {
  await writeFile(
    join(root, "types.mts"),
    `
    import { defineConfig } from "@crosswindcss/cli/config";
    import { build, check, develop, explain, init } from "@crosswindcss/cli";
    const content = { fixture: "published.json" };
    defineConfig({ css: "app.css", registry: { path: "src/blocks.ts" }, content,
      async select(snapshot) { return { entries: [], candidates: snapshot.documents.flatMap(doc => doc.candidates) }; }
    });
    // @ts-expect-error A registry and an existing Tailpack config are alternative inputs.
    defineConfig({ css: "app.css", content, catalog: "tailpack.json", registry: { path: "src/blocks.ts" } });
    (await check({ compare: true })).builds.fullSource?.gzipBytes.toFixed();
    (await build()).output.toUpperCase();
    (await explain({ page: "home" })).pages[0].emitted.join(" ");
    (await explain({ candidate: "flex" })).selectors.join(" ");
    // @ts-expect-error Only one direction of a query is supported at a time.
    await explain({ page: "home", candidate: "flex" });
    await develop({ once: true, onRefresh(event) { event.changed.valueOf(); } });
    await init({ dryRun: true });
  `,
  );
  execFileSync(
    join(root, "node_modules/.bin/tsc"),
    [
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--target",
      "ES2023",
      "--strict",
      "--noEmit",
      "--skipLibCheck",
      "false",
      "--types",
      "node",
      "types.mts",
    ],
    { cwd: root, stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { check, init, build, develop, explain, defineConfig } from "@crosswindcss/cli";
    import { defineConfig as named } from "@crosswindcss/cli/config";
    if (named !== defineConfig) process.exit(1);
  `,
    ],
    { cwd: root },
  );
}

try {
  await installAdapter(
    root,
    await packPackage("cli", root),
    [await packPackage("cloud", root)],
    [
      "typescript@7.0.2",
      "@types/node@24.19.2",
      "playwright@1.64.1",
      "@tailwindcss/cli@4.3.5",
      "tailwindcss@4.3.5",
    ],
  );
  await types();
  await demo();
  await build();
} finally {
  await rm(root, { recursive: true, force: true });
}
