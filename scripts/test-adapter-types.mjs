// Exercise public imports from npm archives in a consumer with no workspace paths.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packPackage } from "./fixtures/packages.mjs";

const readers = ["contentful", "payload", "sanity", "storyblok", "strapi"];
const frameworks = ["astro", "react-router", "remix", "sveltekit", "tanstack-start"];
const packages = [
  "protocol",
  "cloud",
  "publisher",
  "cms",
  "next",
  "nuxt",
  ...readers,
  ...frameworks,
];

// Compile and run the same imports. `next/cloud` runs separately under React's server condition.
const imports = `
import assert from "node:assert/strict";
import {
  parseCatalog, parseCompilerArtifact, parseCompilerInput, parsePreparedRelease,
  parseContentEvent, parseSnapshot, parseInventory, parseSelection, parseReceipt,
  parseRouteObservation, parseLocalManifest, parseManagedManifest,
} from "@crosswindcss/protocol";
import { CloudClient, validateManifest as validateManaged } from "@crosswindcss/cloud";
import { createFrontend, createPageHandlers, createTransport } from "@crosswindcss/cloud/frontend";
import { verifyWebhook as protocolVerifier } from "@crosswindcss/protocol/webhook";
import { StylePublisher } from "@crosswindcss/publisher";
import { HttpManifestStore, validateManifest } from "@crosswindcss/publisher/manifest";
import { RevalidationWebhook, verifyWebhook } from "@crosswindcss/publisher/webhook";
import { prepareCrosswindPublication } from "@crosswindcss/publisher/dva";
import { readSnapshot, syncContent } from "@crosswindcss/cms";
import { createSelector } from "@crosswindcss/cms/selector";
import { document } from "@crosswindcss/cms/source";
import { inventoryFromWordPress } from "@crosswindcss/cms/wordpress";
import { CrosswindStyles } from "@crosswindcss/next";
import { LiveStyles } from "@crosswindcss/next/live";
import mode from "@crosswindcss/next/mode";
${readers.map((name) => `import { ${name} } from "@crosswindcss/${name}";`).join("\n")}
${frameworks.map((name, i) => `import { createCrosswind as adapter${i} } from "@crosswindcss/${name}";`).join("\n")}

assert.equal(mode({ CROSSWIND_ENABLED: "1" }), "source");
assert.equal(validateManifest, parseLocalManifest);
assert.equal(verifyWebhook, protocolVerifier);
const common = {
  scope: { org: "studio", site: "notes", environment: "test" },
  release: "r1", assetOrigin: "https://assets.example",
};
const hostOptions = { ...common, transport: "host", catalogToken: "s".repeat(48), catalogUrl: "https://cms.example/catalog" };

const snapshot = await readSnapshot({
  site: "demo", siteId: 1, sourceSequence: 1,
  sources: [() => [{ id: "1", type: "page", blocks: ["hero"], candidates: ["flex"] }]],
});
const select = createSelector({ entries: { hero: "Hero" } });
const catalog = parseCatalog({ schema_version: 1, entries: { Hero: { candidates: ["p-4"] } } });
assert.deepEqual(parseSelection(select(parseInventory(snapshot)), catalog).entries, ["Hero"]);
const wordpress = inventoryFromWordPress({
  ...snapshot, siteId: 1,
  documents: [{ id: 1, type: "page", blocks: [{ blockName: "hero", attrs: { className: "p-4" } }] }],
});
assert.deepEqual(select(wordpress).candidates, ["p-4"]);
`;

// h3 declares FetchEvent, which belongs to the worker library and conflicts with the DOM library.
const nuxt = 'import { createCrosswind as nuxt } from "@crosswindcss/nuxt";';

const types = `
import type { Inventory, Manifest as Wire, ManagedManifest } from "@crosswindcss/protocol";
import type { Manifest as Published } from "@crosswindcss/publisher";
import type { ManagedManifest as Cloud } from "@crosswindcss/cloud";
import { createCrosswind } from "@crosswindcss/next/cloud";
// @ts-expect-error LiveStyles is available from /live only
import { LiveStyles as WrongRoot } from "@crosswindcss/next";
// @ts-expect-error CrosswindStyles is available from the root only
import { CrosswindStyles as WrongLive } from "@crosswindcss/next/live";
// @ts-expect-error The package has no private source export
import { parseInventory as Private } from "@crosswindcss/protocol/src/index.mjs";

const generic = { ...hostOptions, transport: "host" as const };
const hostManifest: Wire = await createCrosswind(generic).readManifest();
const hosted = { ...common, transport: "host" as const, cmsUrl: "https://cms.example", catalogToken: hostOptions.catalogToken };
const paired: ManagedManifest = await createTransport(hosted).readManifest();
const managedOptions = { ...common, apiUrl: "https://api.example", readToken: "token", notificationSecret: "s".repeat(48) };
const managedResult: ManagedManifest = await createCrosswind(managedOptions).readManifest();
${frameworks.map((_, i) => `adapter${i}(hosted); adapter${i}(generic); adapter${i}(managedOptions);`).join("\n")}
// @ts-expect-error The Host receiver must not accept Cloud credentials
createFrontend({ ...hosted, readToken: "read" });
// @ts-expect-error The host transport requires an enrolled catalog URL or WordPress URL
createTransport({ ...common, transport: "host", catalogToken: "secret" });
const normalized: Inventory = snapshot;
const currentMode: "off" | "source" | "catalog" = mode(process.env, "project");
declare const wire: Wire, published: Published, managed: ManagedManifest, cloud: Cloud;
const toPublisher: Published = wire;
const toWire: Wire = published;
const toCloud: Cloud = managed;
const fromCloud: ManagedManifest = cloud;
CrosswindStyles({ manifest: cloud });
LiveStyles({ initial: published });
// @ts-expect-error Legacy manifests can lack a revision
const revision: string = wire.contentRevision;
// @ts-expect-error Managed manifests can lack a gzip size
const compressed: number = managed.gzipBytes;
// @ts-expect-error Only local manifests support live polling
LiveStyles({ initial: cloud });
`;

const runtime = `
const current = {
  version: 1, site: common.scope.site, release: common.release, hash: "a".repeat(64),
  cssUrl: common.assetOrigin + "/styles.css", bytes: 12, gzipBytes: 33, contentRevision: "rev",
};
let acknowledged;
const receiver = createTransport({
  ...hostOptions, fetch: async () => Response.json(current), revalidate(value) { acknowledged = value; },
});
const sender = new RevalidationWebhook({
  url: "https://front.example/api/crosswind", secret: hostOptions.catalogToken,
  fetch: async (url, options) => receiver.receive(new Request(url, options)),
});
await sender.notify(current);
assert.deepEqual(acknowledged, current);
await assert.rejects(sender.notify({ ...current, release: "other" }), /not serving release/);
await assert.rejects(sender.notify({ ...current, site: "other" }), /HTTP 409/);
assert(!("LiveStyles" in await import("@crosswindcss/next")));
assert(!("CrosswindStyles" in await import("@crosswindcss/next/live")));
await assert.rejects(import("@crosswindcss/protocol/src/index.mjs"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
`;

const dir = await mkdtemp(join(tmpdir(), "crosswind-adapter-types-"));
try {
  const archives = {};
  for (const name of packages) {
    const pkg = await packPackage(name, dir);
    archives[pkg.name] = `file:${pkg.archive}`;
  }
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "crosswind-imports",
      private: true,
      type: "module",
      dependencies: archives,
      overrides: archives,
      devDependencies: {
        typescript: "7.0.2",
        "@types/node": "24.19.2",
        "@types/react": "19.2.17",
        next: "16.4.6",
        react: "19.2.7",
        "react-dom": "19.2.7",
        h3: "1.15.11",
      },
    }),
  );
  const options = { cwd: dir, stdio: "inherit" };
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], options);
  const lock = JSON.parse(await readFile(join(dir, "package-lock.json"), "utf8"));
  const installed = Object.entries(lock.packages).filter(([path]) =>
    path.includes("node_modules/@crosswindcss/"),
  );
  assert.equal(installed.length, packages.length);
  for (const [path, entry] of installed) {
    assert.ok(
      path.startsWith("node_modules/@crosswindcss/") && entry.resolved.startsWith("file:"),
      path,
    );
  }
  await writeFile(join(dir, "consumer.mts"), imports + types);
  await writeFile(join(dir, "nuxt.mts"), nuxt);
  await writeFile(join(dir, "consumer.mjs"), imports + runtime + nuxt);
  const tsc = join(dir, "node_modules/.bin/tsc");
  const flags = [
    "--noEmit",
    "--strict",
    "--module",
    "NodeNext",
    "--target",
    "es2022",
    "--types",
    "node",
    "--skipLibCheck",
    "false",
  ];
  execFileSync(tsc, [...flags, "consumer.mts"], options);
  execFileSync(tsc, [...flags, "--lib", "es2022,webworker", "nuxt.mts"], options);
  execFileSync(process.execPath, ["consumer.mjs"], options);
  execFileSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--input-type=module",
      "-e",
      'import { createCrosswind } from "@crosswindcss/next/cloud";',
    ],
    options,
  );
  console.log(
    `Verified TypeScript and JavaScript imports from ${packages.length} packed packages.`,
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
