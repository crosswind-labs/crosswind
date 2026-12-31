# Crosswind CMS utilities

The `@crosswindcss/cms` package builds complete inventories, sends them to Crosswind, and maps block types to compiler entries. Each CMS adapter includes this dependency and exports `readSnapshot` and `syncContent` alongside its reader. Install your adapter in the sync job. Install `@crosswindcss/cms` directly when writing a custom source or using its selector in a separate compiler project. [Choose a CMS adapter](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#content-management-systems)

## Send a complete inventory

Run a server job with one or more published sources. Each document's combination of type, ID and locale must be unique across sources. Create the database's parent directory on a persistent local volume.

```js
import { sanity, syncContent } from "@crosswindcss/sanity";

const pages = sanity({ projectId: "abc123", dataset: "production", types: ["page"] });
const result = await syncContent({
  sources: [pages],
  siteId: "website-production-cms",
  database: "/var/lib/crosswind/website.sqlite",
  apiUrl: process.env.CROSSWIND_API_URL,
  scope: { org: "agency", site: "website", environment: "production" },
  contentToken: process.env.CROSSWIND_CONTENT_TOKEN,
});
console.log(result.status, result.sequence);
```

Schedule this job, for example with `*/5 * * * * /usr/bin/node /app/sync-crosswind.mjs`. For faster updates, enqueue the same job from an authenticated publish, unpublish or delete hook after the CMS transaction commits. A scheduled run also picks up missed hooks. A failed run throws so the job runner can retry. `sent` means Cloud accepted the snapshot. Wait for CSS publication before invalidating cached pages in the frontend receiver.

Keep the CMS's usual HTML revalidation for edits such as title changes. Those edits can leave the stylesheet inventory unchanged.

The SQLite outbox binds to one API URL, environment and CMS installation. All workers for that binding must use the same durable file. A restart retries the staged bytes and sequence, then collects newer changes. When migrating an existing source to a fresh outbox, set `initialSequence` to the last sequence Cloud accepted and preserve the original `siteId`. Back up the outbox with the CMS.

For an existing queue or a serverless job with its own durable store, use `readSnapshot({ site, siteId, sourceSequence, sources: [pages] })` from your CMS adapter or `@crosswindcss/cms`. Persist its serialized bytes with the allocated sequence before sending them through `CloudClient.pushSnapshot` or serving them from your authenticated pull endpoint. An incomplete page, duplicate document identity, or inventory over 4 MiB fails the collection.

## Map blocks to Tailpack entries

Each inventory document contains `id`, `type`, optional `locale`, and two sorted lists, `blocks` and `candidates`. Map the block names your CMS publishes to Tailpack entry IDs. For new releases, use strict coverage so a renamed block stops the build before it loses its styles.

```js
// crosswind-runtime.cjs, passed to crosswind-compiler artifact --runtime
const { createSelector } = require("@crosswindcss/cms/selector");
exports.config = require("./tailwind.config.cjs");
exports.select = createSelector({
  coverage: "strict",
  mappingFile: "crosswind-runtime.cjs",
  baseEntries: ["site-shell"],
  entries: { page: "page-layout", hero: ["hero", "button"], "layout.hero": "hero" },
  ignore: ["seo", "wrapper"],
});
```

The selector always adds `baseEntries` and the explicit classes from each document. A mapping for the document's own type, such as `page`, is optional. Some readers also put that type in `blocks`. The selector treats both occurrences as the same document type.

Use `ignore` for metadata or wrappers whose styles the application already supplies. The reader still collects their children and explicit class fields. Every other block needs at least one entry. If a page contains `heroFeature` after a rename, strict selection throws `CW_UNMAPPED_BLOCK` with the document ID, block name and mapping file. Correct the mapping or revert the rename before retrying.

### Check an existing integration

Start with `coverage: "report"` in your local `crosswind-runtime.cjs`. Save a complete published inventory as `snapshot.json` beside it and run this check with Node. Keep the snapshot and report out of source control.

```js
// check-mappings.cjs
const { select } = require("./crosswind-runtime.cjs");
const { coverage } = select(require("./snapshot.json"));
console.table(coverage.unknown);
```

Review `mapped`, `ignored` and `unknown` in the returned coverage report. Each list identifies the document and block, including the locale when available. Report mode still produces a selection, even if a block has no mapping. Check each unknown against the renderer. Once the list is empty, set `coverage` to `"strict"` and prepare a new release. A local `UnmappedBlockError` exposes the same report as `error.coverage`.

Version 0.2 defaults to strict coverage. Setting `coverage: "legacy"` preserves the original `{ entries, candidates }` result and allows unmapped blocks. Coverage checks only names present in the inventory. For schema-specific variants, raw CMS block objects or custom references, normalize the source first or supply your own selector and snapshot format.

### Include template children

Astro, Vue and Svelte components can be Tailpack entry paths. Tailpack scans each selected file for complete class names. List child templates and scripts used inside the component in `sources`. For example, this `tailpack.json` maps the `hero` entry to a Vue component and the button it renders.

```json
{
  "version": 1,
  "root": ".",
  "entries": {
    "hero": { "path": "src/components/Hero.vue", "sources": ["src/components/Button.vue"] },
    "site-shell": { "path": "src/layouts/Shell.vue" }
  }
}
```

## Convert a WordPress catalog

Use `inventoryFromWordPress` with a complete response from the WordPress adapter's `/wp-json/crosswind/catalog` endpoint when the site uses the default `parse_blocks()` parser. Keep the authenticated read on the server. The converter keeps the post ID, type, block names and explicit `attrs.className` tokens. It discards post HTML, uploads and other attributes.

```js
import { inventoryFromWordPress } from "@crosswindcss/cms/wordpress";

const inventory = inventoryFromWordPress(await response.json(), {
  reusableBlocks: {
    8: [{ blockName: "core/paragraph", attrs: { className: "p-8" } }],
  },
});
```

The converter follows `innerBlocks`. For a synced pattern such as `core/block` with `attrs.ref: 8`, supply the parsed blocks from that `wp_block` post at the same revision. The example shows the shape of one lookup. A missing or circular reference fails the conversion. Omit `reusableBlocks` if the catalog already expands references or the site has none.

Managed catalogs include a sequence. For an older catalog, pass the durable `sourceSequence` allocated for that snapshot. The converter preserves the site's `contentRevision` and `publishing` flag. A custom parser, a plugin that stores utilities in other fields or HTML-dependent styling needs a source that extracts those inputs explicitly.
