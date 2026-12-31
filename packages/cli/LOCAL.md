# Build CSS from your pages

Crosswind reads the list of blocks across your site. Tailpack follows each
selected renderer through its imports. Your project's Tailwind CLI combines
the resulting classes with utilities entered in the CMS. You can deploy the
CSS with the site and stop here.

## Try the two-page site

Use Node.js 24 with npm. Start in a directory where `example` does not exist.

```sh
npm exec --yes --package=@crosswindcss/cli@0.2.0 -- crosswind demo --output example
```

Open the loopback URL. Try moving Hero to About. As long as either page
still uses Hero, its Button keeps its hover style. Change the spacing above
and below the large breakpoint. Try a missing mapping. The demo can keep
the last successful HTML and CSS because it owns both.

Press Ctrl+C. With `--output` the new folder is yours to inspect. Without
it, the CLI cleans up the temporary project. The demo uses a bundled
Tailpack catalog, a file-backed inventory and a pinned npm lockfile. It
runs `npm ci --ignore-scripts` in the example directory. Use `--offline`
once those packages are in your npm cache.

After stopping the server, rebuild the example from its source.

```sh
cd example
npm install -D @crosswindcss/cli@0.2.0 @crosswindcss/tailpack@0.1.0
npm exec --offline -- crosswind check --compare
npm exec --offline -- crosswind explain --page home
npm exec --offline -- crosswind build --output public/site.css
```

## Start with one page in your app

Install the CLI and Tailpack as development dependencies in your app.
Use `npm exec --offline -- crosswind` in place of `crosswind` below when
running outside a package script.

The scanner lookup order is `TAILPACK_BIN`, the project's npm package,
then `tailpack` on PATH. Install matching v4 versions of `tailwindcss` and
`@tailwindcss/cli` in the app. The example uses 4.3.5.

Use one existing registry with named relative imports. In `src/blocks.ts`
the keys must match the names in your content.

```ts
import { Hero, FAQ } from "./components"

export const blocks = { "acme/hero": Hero, "acme/faq": FAQ } as const
```

Save a sanitized inventory as `tests/home.json`. Keep the published names
and complete utility tokens. Omit titles, body HTML and credentials.

```json
{
  "version": 1,
  "site": "example",
  "siteId": 1,
  "sourceSequence": 1,
  "contentRevision": "styles-1",
  "publishing": true,
  "documents": [
    { "id": "home", "type": "page", "blocks": ["acme/hero"], "candidates": ["lg:py-24"] }
  ]
}
```

Run `crosswind init` to choose paths interactively. For a repeatable setup,
review the proposed additions and apply the same choices.

```sh
crosswind init --css src/app.css --registry src/blocks.ts --fixture tests/home.json --dry-run --json
crosswind init --css src/app.css --registry src/blocks.ts --fixture tests/home.json --apply
```

The installer reads the named files and your dependency versions. It offers
one config, adds an `@source` for the development feed to the named CSS and
ignores `.crosswind/` in Git. It leaves package scripts and lockfiles alone.
Use `--registry-export` if the registry has a different name. With an existing
config, name `--css` explicitly to repair the feed. Setup never runs that config.

Add shared layouts and any classes that must be present in every build.
For a TypeScript project, `crosswind.config.ts` might look like this.

```ts
import { defineConfig } from "@crosswindcss/cli/config"

export default defineConfig({
  css: "src/app.css",
  always: { shell: { path: "src/shell.tsx", exports: ["Shell"] } },
  registry: { path: "src/blocks.ts", export: "blocks" },
  content: { fixture: "tests/home.json", ignore: ["acme/metadata"] },
  sources: ["src"],
  required: ["flex"]
})
```

For JavaScript, export the same object from `crosswind.config.mjs`. Pick
one config. The CLI imports it as trusted project code. The registry reader
only parses static declarations. Computed keys, spreads and custom loaders
need explicit `entries` in place of `registry`, for example
`entries: { "acme/hero": { path: "src/hero.tsx", exports: ["Hero"] } }`.
Include nested templates and runtime-only classes in each entry's `sources`
and `candidates`. Use `ignore` only for blocks styled elsewhere.

If you already have a Tailpack **config**, replace `always` and `registry`
with the following fields. The CLI builds a fresh catalog from that file.

```js
catalog: "tailpack.json",
baseEntries: ["shell"],
entries: { "acme/hero": "hero", "acme/faq": "faq" }
```

A custom `select(snapshot)` can return a promise. Return `entries`,
optional `candidates` and any `handled` or `ignored` type names. To
read a projected variant, use `doc.variants?.["acme/hero"]` on a document.
Choose entries for those variants in the selector. To
attribute a variant to a page, supply `coverage.mapped` rows with
`documentId`, `documentType`, optional `locale`, `block` and `entries`,
and include the `ignored` and `unknown` arrays in `coverage`. The selector
runs once for the entire site. Crosswind can only report per-page ownership
for mappings, explicit coverage and per-document candidates.

## Keep your existing development server

```sh
crosswind dev -- next dev
crosswind dev --once --fixture tests/home.json
```

Use the first form for your regular dev script. Keep your original command
available for troubleshooting. The feed writes `.crosswind/dev.txt` before
starting the app and replaces it only when the sorted content classes change.
Your app still scans its usual sources. Restart after editing the registry
or config. The second form refreshes once and exits.

For live content provide `content.read({ signal })` returning a complete
inventory. Advance the sequence on saves, include all locales and keep the
site and CMS installation IDs stable. Reads time out after 30 seconds.
Set `content.intervalMs` to change the one-second polling interval. A failed
initial read stops startup. A later failure or older sequence marks the
feed stale and preserves the last valid file. An explicit `--fixture`
chooses offline input even with a live reader configured. Only `dev --drafts`
accepts unpublished input.

## Verify what you ship

```sh
crosswind check --compare
crosswind explain 'hover:bg-blue-700'
crosswind explain --page home
crosswind preview -- node scripts/render.mjs
crosswind build --output public/site.css
```

- **Check** starts a fresh Tailwind process for each of the selected,
  all-entry and full-source builds. All three use the same content classes,
  CSS entry, theme, plugins and minification. Use a direct Tailwind import.
  Replace legacy `@config` with CSS `@theme` and `@plugin` directives.
  Use the default `:` separator for variants.
  The CLI disables automatic discovery in memory and removes the dev feed.
  Other explicit `@source` directives still contribute. Check those first if
  a rule appears unexpectedly. The full-source comparison uses `sources`,
  which defaults to `src`.
- **Explain** joins a selected class to the page, block, Tailpack source
  and emitted selector. A class query exits nonzero when no rule exists.
  Use `--page` to see the entries and emitted classes for a document.
- **Preview** passes the absolute path of `.crosswind/site.css` to your
  renderer as `CROSSWIND_CSS`. Serve that file in the actual layout. You
  can save the command as `preview: { command: ["node", "scripts/render.mjs"] }`.
  A renderer starting successfully tells you nothing about unvisited routes.
  Check hover, focus, disabled states, breakpoints and navigation in a browser.
- **Build** uses the selected CSS. In CI, use a complete published inventory
  for this release. A single-page fixture is sufficient only for a one-page
  site. Include the output in your normal deploy, fingerprint it with the
  other assets and keep the previous HTML and CSS together for rollback.

An unmapped block or a missing `required` rule fails the build before it
replaces the stylesheet. Crosswind cannot infer that every class is a
Tailwind utility. Review `unmatchedContent` and the full-source differences
in `.crosswind/report.json`. The generated catalog and `used.txt` are also
under `.crosswind/`. Keep that directory private. To remove the integration,
restore your previous scripts and CSS inputs, remove the added `@source`,
then remove the config and generated directory.

## Automate the same checks

```js
import { check, build, explain } from "@crosswindcss/cli"

const report = await check({ directory: "site", compare: true })
console.log(report.builds.selected.gzipBytes)
const trace = await explain({ directory: "site", candidate: "hover:bg-blue-700" })
if (!trace.ok) throw new Error("Missing Button hover style")
await build({ directory: "site", output: "public/site.css" })
```

The package also exports `init`, `defineConfig` and `develop`. Pass an
AbortSignal to stop a feed. CLI commands accept `--json`. A running feed
prints one JSON object per event and routes child logs to stderr.

## Optional publishing

The local build uses the Apache-licensed Crosswind CLI, Cloud client,
protocol and Tailpack. It makes no service requests unless your own
configuration does. A static CSS file needs no publishing service.

For a separately hosted compiler, prepare a trusted runtime and catalog
with `@crosswindcss/compiler`. That package has its own BUSL license and
targets Node 24. It defaults to Tailwind 3.4.4. For the opt-in 4.3.5
compiler, follow the [portable release instructions](https://github.com/crosswind-labs/crosswind/blob/main/packages/compiler/README.md#try-tailwind-435).
Prepare the release from the source CSS and selector. The generated static
CSS alone cannot compile future edits. See `crosswind help cloud` for
account and binding commands.
