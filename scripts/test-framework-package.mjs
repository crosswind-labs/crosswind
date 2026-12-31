// Build the documented routes and layouts from the packed archives in standalone Node apps.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { installAdapter, packPackage } from "./fixtures/packages.mjs";

const html =
  "<!doctype html><html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>";
const routeFiles = ["app/routes/api.crosswind.ts", "app/root.tsx"];
const frameworks = {
  next: {
    config: "src/lib/crosswind.ts",
    guideFiles: ["src/app/api/crosswind/route.ts", "src/app/layout.tsx"],
    scope: { org: "agency", site: "example", environment: "staging" },
    packages: [
      "next@16.4.6",
      "react@19.2.7",
      "react-dom@19.2.7",
      "typescript@7.0.2",
      "@types/node@24.19.2",
      "@types/react@19.2.17",
    ],
    files: {
      "src/app/page.tsx": "export default function Home() { return <p>Crosswind fixture</p>; }",
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    },
    build: ["next", "build"],
    server: ["next", "start"],
  },
  astro: {
    config: "src/lib/crosswind.ts",
    guideFiles: ["src/pages/api/crosswind.ts", "src/layouts/Base.astro"],
    packages: ["astro@6.4.8", "@astrojs/node@10.1.4"],
    files: {
      "astro.config.mjs":
        'import node from "@astrojs/node"; export default {output:"server",adapter:node({mode:"standalone"})};',
      "src/pages/index.astro":
        '---\nimport Base from "../layouts/Base.astro";\n---\n<Base>Crosswind fixture</Base>',
    },
    build: ["astro", "build"],
    server: ["node", "dist/server/entry.mjs"],
  },
  "tanstack-start": {
    config: "src/lib/crosswind.server.ts",
    guideFiles: ["src/lib/stylesheet.ts", "src/routes/api.crosswind.ts", "src/routes/__root.tsx"],
    packages: [
      "@tanstack/react-start@1.170.0",
      "@tanstack/react-router@1.170.46",
      "@vitejs/plugin-react@6.3.0",
      "vite@8.4.0",
      "react@19.2.7",
      "react-dom@19.2.7",
      "srvx@1.0.8",
    ],
    files: {
      "vite.config.ts":
        'import {defineConfig} from "vite"; import react from "@vitejs/plugin-react"; import {tanstackStart} from "@tanstack/react-start/plugin/vite"; export default defineConfig({plugins:[tanstackStart(),react()]});',
      "src/router.tsx":
        'import {createRouter} from "@tanstack/react-router"; import {routeTree} from "./routeTree.gen"; export const getRouter=()=>createRouter({routeTree});',
      "src/routes/index.tsx":
        'import {createFileRoute} from "@tanstack/react-router"; export const Route=createFileRoute("/")({component:()=> <p>Crosswind fixture</p>});',
    },
    build: ["vite", "build"],
    server: ["srvx", "--prod", "-s", "../client", "dist/server/server.js"],
  },
  sveltekit: {
    config: "src/lib/server/crosswind.ts",
    guideFiles: [
      "src/routes/api/crosswind/+server.ts",
      "src/routes/+layout.server.ts",
      "src/routes/+layout.svelte",
    ],
    packages: [
      "@sveltejs/kit@2.70.4",
      "@sveltejs/adapter-node@5.5.8",
      "@sveltejs/vite-plugin-svelte@6.2.4",
      "svelte@5.59.2",
      "vite@7.3.8",
    ],
    files: {
      "svelte.config.js":
        'import adapter from "@sveltejs/adapter-node"; export default {kit:{adapter:adapter()}};',
      "vite.config.js":
        'import {sveltekit} from "@sveltejs/kit/vite"; export default {plugins:[sveltekit()]};',
      "src/app.html": html,
      "src/routes/+page.svelte": "<p>Crosswind fixture</p>",
    },
    build: ["vite", "build"],
    server: ["node", "build/index.js"],
  },
  nuxt: {
    config: "server/utils/crosswind.ts",
    guideFiles: ["server/api/crosswind.post.ts", "server/api/crosswind.get.ts", "app/app.vue"],
    packages: ["nuxt@4.7.0", "h3@1.15.11"],
    files: {
      "nuxt.config.ts": 'export default defineNuxtConfig({compatibilityDate:"2025-07-15"});',
      "app/pages/index.vue": "<template>Crosswind fixture</template>",
    },
    build: ["nuxt", "build"],
    server: ["node", ".output/server/index.mjs"],
  },
  "react-router": {
    config: "app/crosswind.server.ts",
    guideFiles: routeFiles,
    packages: [
      "react-router@7.18.7",
      "@react-router/dev@7.18.7",
      "@react-router/node@7.18.7",
      "@react-router/serve@7.18.7",
      "vite@7.3.8",
      "react@19.2.7",
      "react-dom@19.2.7",
    ],
    files: {
      "app/routes.ts":
        'import {index,route} from "@react-router/dev/routes"; export default [index("routes/home.tsx"),route("api/crosswind","routes/api.crosswind.ts")];',
      "app/routes/home.tsx": "export default function Home(){return <p>Crosswind fixture</p>}",
      "vite.config.js":
        'import {reactRouter} from "@react-router/dev/vite"; export default {plugins:[reactRouter()]};',
    },
    build: ["react-router", "build"],
    server: ["react-router-serve", "build/server/index.js"],
  },
  remix: {
    config: "app/crosswind.server.ts",
    guideFiles: routeFiles,
    packages: [
      "@remix-run/react@2.17.5",
      "@remix-run/dev@2.17.5",
      "@remix-run/serve@2.17.5",
      "@remix-run/node@2.17.5",
      "isbot@5.2.4",
      "vite@6.4.6",
      "react@18.3.1",
      "react-dom@18.3.1",
    ],
    files: {
      "app/routes/_index.tsx": "export default function Index(){return <p>Crosswind fixture</p>}",
      "vite.config.js":
        'import {vitePlugin} from "@remix-run/dev"; export default {plugins:[vitePlugin()]};',
    },
    build: ["remix", "vite:build"],
    server: ["remix-serve", "build/server/index.js"],
  },
};

// Add --host to exercise the self-hosted catalog instead of the managed API.
const host = process.argv[3] === "--host";
if (process.argv.length > (host ? 4 : 3)) throw new Error("Usage: <framework> [--host]");
const name = process.argv[2],
  spec = frameworks[name];
if (!Object.hasOwn(frameworks, name))
  throw new Error(`Choose a fixture: ${Object.keys(frameworks).join(", ")}`);
const dir = await mkdtemp(join(tmpdir(), `crosswind-${name}-`));
const scope = spec.scope ?? { org: "agency", site: "website", environment: "production" };
const secret = "receiver-fixture-".repeat(3);
let generation = 1;
const cssUrl = () => `https://css.example/${generation}.css`;
const api = createServer((req, res) => {
  const authorized = host
    ? req.url === "/catalog/manifest?release=r1" && req.headers["x-crosswind-token"] === secret
    : req.url ===
        `/v1/orgs/${scope.org}/sites/${scope.site}/environments/${scope.environment}/manifests/r1` &&
      req.headers.authorization === "Bearer fixture-read";
  if (!authorized) {
    res.writeHead(403).end();
    return;
  }
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      version: 1,
      site: scope.site,
      release: "r1",
      ...(host
        ? { mode: "catalog", builtAt: new Date().toISOString() }
        : { publication: generation, generation, publishedAt: 1 }),
      hash: String(generation).repeat(64),
      bytes: 60,
      gzipBytes: 40,
      contentRevision: `cms-${generation}`,
      cssUrl: cssUrl(),
    }),
  );
});
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
let app;
try {
  const bin = (name) => (name === "node" ? process.execPath : join(dir, "node_modules/.bin", name));
  const opt = { cwd: dir, stdio: "inherit" };
  const shared = [];
  for (const pkg of spec.shared ?? ["cloud"]) shared.push(await packPackage(pkg, dir));
  const adapter = await packPackage(name, dir);
  await installAdapter(dir, adapter, shared, spec.packages);
  const lock = JSON.parse(await readFile(join(dir, "package-lock.json"), "utf8"));
  assert(
    !Object.keys(lock.packages).some((path) => path.endsWith("node_modules/@aws-sdk/client-s3")),
  );
  const guide = await readFile(join(dir, "node_modules", adapter.name, "README.md"), "utf8");
  const blocks = [...guide.matchAll(/^```\w+\n([\s\S]*?)^```/gm)].map((match) => match[1]);
  const guideFiles = [spec.config, ...spec.guideFiles];
  const files = { ...spec.files };
  for (const file of guideFiles) {
    const snippets = blocks.filter((block) =>
      block.split("\n", 3).some((line) => line.includes(file)),
    );
    assert.equal(snippets.length, 1, `Expected one README example for ${file}`);
    files[file] = snippets[0];
  }
  if (host) {
    // Keep the framework's guide routes verbatim. Change only the server credentials.
    files[spec.config] = files[spec.config]
      .replace(
        "apiUrl: process.env.CROSSWIND_API_URL!",
        'transport: "host" as const, allowLocalHttp: true, catalogUrl: process.env.CROSSWIND_CATALOG_URL!',
      )
      .replace(
        "readToken: process.env.CROSSWIND_READ_TOKEN!",
        "catalogToken: process.env.CROSSWIND_CATALOG_TOKEN!",
      )
      .replace("notificationSecret: process.env.CROSSWIND_NOTIFICATION_SECRET!,", "");
    assert.match(files[spec.config], /CROSSWIND_CATALOG_URL/);
  }
  for (const [file, source] of Object.entries(files)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), source);
  }
  const apiPort = await listen(api);
  const reserve = createServer(),
    port = await listen(reserve);
  await new Promise((done) => reserve.close(done));
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    ORIGIN: origin,
    NODE_ENV: "production",
    ASTRO_TELEMETRY_DISABLED: "1",
    NUXT_TELEMETRY_DISABLED: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    CROSSWIND_CATALOG_URL: `http://127.0.0.1:${apiPort}/catalog`,
    CROSSWIND_CATALOG_TOKEN: secret,
    CROSSWIND_API_URL: `http://127.0.0.1:${apiPort}`,
    CROSSWIND_ASSET_ORIGIN: "https://css.example",
    CROSSWIND_RELEASE: "r1",
    CROSSWIND_READ_TOKEN: "fixture-read",
    CROSSWIND_NOTIFICATION_SECRET: secret,
  };
  const build = spawn(bin(spec.build[0]), spec.build.slice(1), { ...opt, env });
  assert.deepEqual(await once(build, "exit"), [0, null], "framework build failed");
  app = spawn(bin(spec.server[0]), spec.server.slice(1), { ...opt, env });
  let response;
  for (let i = 0; i < 150 && app.exitCode === null; i++) {
    try {
      response = await fetch(origin);
      break;
    } catch {
      await delay(100);
    }
  }
  assert.equal(response?.status, 200, "SSR page failed");
  const page = await response.text();
  assert.ok(page.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1].includes(`href="${cssUrl()}"`), page);
  assert.ok(!page.includes(secret) && !page.includes("fixture-read"));
  const firstUrl = cssUrl();
  generation++;
  if (name === "next") {
    const cached = await fetch(origin);
    assert.ok(
      (await cached.text()).includes(`href="${firstUrl}"`),
      "expected the cached Next.js stylesheet before notification",
    );
  }
  async function notify(fromHost) {
    const body = JSON.stringify(
      fromHost
        ? {
            version: 1,
            site: scope.site,
            release: "r1",
            hash: String(generation).repeat(64),
            contentRevision: `cms-${generation}`,
          }
        : {
            event: "crosswind.manifest.published",
            scope,
            manifest: { site: scope.site, release: "r1" },
          },
    );
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    const prefix = fromHost ? "x-class-catalog" : "x-crosswind";
    return fetch(`${origin}/api/crosswind`, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        [prefix + "-timestamp"]: timestamp,
        [prefix + "-signature"]: fromHost ? signature : `v1=${signature}`,
      },
    });
  }
  const mismatch = await notify(!host);
  assert.equal(mismatch.status, 409, "receiver accepted the other transport");
  await mismatch.body?.cancel();
  const receipt = await notify(host);
  assert.equal(receipt.status, 200);
  assert.deepEqual(await receipt.json(), host ? { ok: true } : { ok: true, generation });
  assert.ok((await (await fetch(origin)).text()).includes(`href="${cssUrl()}"`));
  console.log(
    `${name} rendered both stylesheet generations and received a signed ${host ? "Host" : "Cloud"} publication.`,
  );
} finally {
  if (app && app.exitCode === null && app.signalCode === null) {
    const stopped = once(app, "exit");
    app.kill();
    await stopped;
  }
  if (api.listening) await new Promise((done) => api.close(done));
  await rm(dir, { recursive: true, force: true });
}
