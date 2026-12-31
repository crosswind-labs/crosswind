// Run the published guide in an isolated production Next application.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { listen, startFixture } from "./fixtures/delivery.mjs";
import { installAdapter, packPackage } from "./fixtures/packages.mjs";

const dir = await mkdtemp(join(tmpdir(), "crosswind-delivery-"));
const fixture = await startFixture();
const { state, notify, publish } = fixture;
const options = {
  cwd: dir,
  stdio: "inherit",
  env: { ...process.env, ...fixture.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
};
const next = join(dir, "node_modules/.bin/next");
let app, browser;
async function run(command, ...args) {
  const child = spawn(command, args, options);
  assert.deepEqual(await once(child, "exit"), [0, null], `${args[0]} failed`);
}

async function install() {
  const meta = JSON.parse(
    await readFile(new URL("../packages/next/package.json", import.meta.url)),
  );
  const shared = [];
  for (const name of Object.keys(meta.dependencies))
    if (name.startsWith("@crosswindcss/")) shared.push(await packPackage(name.split("/")[1], dir));
  const adapter = await packPackage("next", dir);
  await installAdapter(dir, adapter, shared, [
    "next@16.4.6",
    "react@19.2.7",
    "react-dom@19.2.7",
    "playwright@1.64.1",
    "typescript@7.0.2",
    "@types/node@24.19.2",
    "@types/react@19.2.17",
  ]);
  const guide = await readFile(join(dir, "node_modules", adapter.name, "DELIVERY.md"), "utf8");
  // Check the public declarations without Next's generated skipLibCheck setting.
  await writeFile(
    join(dir, "consumer.mts"),
    `
    import { createWordPressCrosswind, type WordPressCrosswindOptions } from "@crosswindcss/next/delivery";
    import { createWordPressDelivery, validateFallback } from "@crosswindcss/cloud/delivery";
    import { prepareFallback } from "@crosswindcss/cloud/fallback";
    declare const options: WordPressCrosswindOptions;
    const delivery = createWordPressDelivery(options);
    const fallback = await prepareFallback({ delivery, readManifest: async () => validateFallback(options.fallback, options).manifest });
    const server = createWordPressCrosswind({ ...options, fallback });
    const page = await server.loadPage({ route: "/", load: () => Math.random() < .5 ? null : {
      data: { title: "Test" }, pageRevision: "v1", styleRevision: "managed-1", visibility: "public" as const,
    } });
    const title: string | undefined = page?.data.title;
    const paired = await server.loadPage({ route: "/", wordpress: true, load: () => ({
      data: { title: "Test" }, pageRevision: "v1", styleRevision: "managed-1", visibility: "public" as const,
    }) });
    const publicTitle: string | undefined = paired?.data.title;
    // @ts-expect-error WordPress can revoke public access between requests.
    paired.data.title;
    // @ts-expect-error A missing page cannot be rendered as a pair.
    page.data.title;
  `,
  );
  await run(
    join(dir, "node_modules/.bin/tsc"),
    "--strict",
    "--noEmit",
    "--module",
    "NodeNext",
    "--types",
    "node",
    "--target",
    "es2022",
    "--skipLibCheck",
    "false",
    "consumer.mts",
  );
  await rm(join(dir, "consumer.mts"));
  await run(
    process.execPath,
    "--conditions=react-server",
    "--input-type=module",
    "-e",
    'import { createWordPressCrosswind } from "@crosswindcss/next/delivery";',
  );
  const files = {
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        paths: { "@/*": ["./src/*"] },
        strict: true,
        allowJs: true,
        resolveJsonModule: true,
      },
    }),
    "src/app/layout.tsx": `export default function Layout({ children }: { children: React.ReactNode }) {
      return <html><body>{children}</body></html>;
    }`,
    "src/lib/content.ts": `import { PagePendingError, type PageSnapshot } from "@crosswindcss/next/delivery";
      type Page = { title: string };
      export async function readPageWithRevision(route: string, signal: AbortSignal): Promise<PageSnapshot<Page> | null> {
        const response = await fetch(process.env.CROSSWIND_CMS_URL + "/page", { signal, cache: "no-store" });
        if (response.status === 409) throw new PagePendingError();
        if (!response.ok) throw new Error("Page read failed.");
        return response.json();
      }
      export function renderPage(data: Page, href: string) {
        return Response.json({ title: data.title, href }, { headers: { "Cache-Control": "private, no-store" } });
      }`,
  };
  for (const [, file, code] of guide.matchAll(
    /^```(?:js|ts|tsx)\n\/\/ ([^\n]+)\n([\s\S]*?)^```/gm,
  )) {
    // Loopback only. Record the exact moment cache invalidation becomes safe.
    files[file] = code
      .replace("export const config = {", "export const config = { allowLocalHttp: true,")
      .replace(
        "waitMs: 1000,",
        `waitMs: 500,
        async beforeRevalidate(manifest) {
          await fetch(config.cmsUrl + "/purge/" + manifest.generation, { method: "POST" });
        },`,
      );
  }
  for (const [path, source] of Object.entries(files)) {
    await mkdir(join(dir, dirname(path)), { recursive: true });
    await writeFile(join(dir, path), source);
  }
}

try {
  await install();
  const initial = ".hero{padding:8px}";
  const first = publish(initial);
  await run(process.execPath, "prepare-css.mjs");
  assert.equal(await readFile(join(dir, "public", first), "utf8"), initial);
  assert.equal(state.reads, 1);
  await run(next, "build");
  const buildId = () => readFile(join(dir, ".next/BUILD_ID"), "utf8");
  const id = await buildId();
  const reserve = createServer();
  const port = await listen(reserve);
  await new Promise((done) => reserve.close(done));
  const origin = `http://127.0.0.1:${port}`;
  app = spawn(next, ["start", "-p", String(port), "-H", "127.0.0.1"], options);
  const get = (path = "/") => fetch(origin + path, { signal: AbortSignal.timeout(5000) });
  let response;
  for (let attempt = 0; attempt < 150 && app.exitCode === null; attempt++) {
    try {
      response = await get();
      break;
    } catch {
      await delay(100);
    }
  }
  assert.equal(response?.status, 200);
  const html = await response.text();
  assert.ok(html.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1].includes(`href="${first}"`));
  assert.ok(
    !html.includes(fixture.env.CROSSWIND_NOTIFICATION_SECRET) && !html.includes("fixture-read"),
  );
  state.mirrorDown = true;
  assert.equal(
    await (await get(first)).text(),
    initial,
    "bundled CSS must work without the mirror",
  );
  state.mirrorDown = false;
  assert.equal(await (await get(fixture.oldHref)).text(), fixture.previous);
  const head = await fetch(origin + fixture.oldHref, {
    method: "HEAD",
    headers: { "accept-encoding": "identity" },
  });
  assert.equal(head.status, 200);
  assert.match(head.headers.get("content-type"), /^text\/css/);
  assert.match(head.headers.get("cache-control"), /immutable/);
  assert.equal(await head.text(), "");
  assert.equal((await notify(origin, "release-A")).status, 409);
  assert.equal(state.reads, 1);

  const { chromium } = createRequire(join(dir, "package.json"))("playwright");
  if (process.argv.includes("--install-browser"))
    await run(
      process.execPath,
      "node_modules/playwright/cli.js",
      "install",
      "--with-deps",
      "--only-shell",
      "chromium",
    );
  browser = await chromium.launch();
  const tab = await browser.newPage({ javaScriptEnabled: false });
  async function visit(title, padding) {
    assert.equal((await tab.goto(origin)).status(), 200);
    assert.equal(await tab.locator("h1").innerText(), title);
    const actual = await tab.locator("h1").evaluate((el) => getComputedStyle(el).paddingTop);
    assert.equal(actual, padding);
  }
  state.title = "Renamed";
  await visit("Renamed", "8px");
  state.revision = 2;
  state.title = "Unpublished edit";
  await visit("Renamed", "8px");
  const cold = await get("/news");
  assert.equal(cold.status, 503);
  assert.match(cold.headers.get("cache-control"), /no-store/);
  assert.equal(cold.headers.get("retry-after"), "5");
  assert.match(await cold.text(), /<style>/);
  assert.equal(state.reads, 1, "ordinary requests must stay off the Cloud API");

  state.revision = 3;
  state.title = "Recovered";
  const css = ".hero{padding:24px}@media(min-width:1024px){.hero{padding:96px}}";
  const latest = publish(css);
  state.mirrorDown = true;
  assert.equal((await notify(origin)).status, 503);
  assert.deepEqual(state.purges, []);
  await visit("Renamed", "8px");
  state.mirrorDown = false;
  const receipt = await notify(origin);
  assert.equal(receipt.status, 200);
  assert.deepEqual(await receipt.json(), { ok: true, generation: 3 });
  assert.deepEqual(state.purges, ["/purge/3"]);
  for (const [width, padding] of [
    [390, "24px"],
    [1280, "96px"],
  ]) {
    await tab.setViewportSize({ width, height: 800 });
    await visit("Recovered", padding);
  }
  assert.deepEqual(await (await get("/news")).json(), { title: "Recovered", href: latest });
  assert.match((await get(latest)).headers.get("cache-control"), /immutable/);
  assert.equal(await (await get(first)).text(), initial);
  assert.equal(await (await get(fixture.oldHref)).text(), fixture.previous);
  state.removed = true;
  assert.equal((await get("/news")).status, 404);
  assert.equal(state.reads, 3);
  assert.equal(await buildId(), id);
  console.log(
    "Packed WordPress delivery passed with JavaScript disabled across two edits and a mirror outage.",
  );
} finally {
  await browser?.close();
  if (app && app.exitCode === null && !app.signalCode) {
    app.kill();
    await once(app, "exit");
  }
  fixture.close();
  await rm(dir, { recursive: true, force: true });
}
