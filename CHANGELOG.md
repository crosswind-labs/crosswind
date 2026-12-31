# Changelog

## Crosswind 0.2.0 preview

Packages have independent versions. See the
[tested versions](docs/SUPPORT.md) and [Field Notes package pins](examples/wordpress-next/versions.json).

### Upgrade an existing integration

1. **Check the inventory before enabling strict selection.** In
   `@crosswindcss/cms` 0.2.0, `createSelector` rejects unmapped blocks by
   default. Start with [report mode](packages/cms/README.md#map-blocks-to-tailpack-entries)
   against a full published snapshot. Give each unknown block a renderer
   or explicitly ignore a wrapper. Switch to strict mode and try a rename.
   `CW_UNMAPPED_BLOCK` identifies the document and block to fix. For a
   temporary migration window, `coverage: "legacy"` retains the old result
   shape and permits unmapped blocks.
2. **Upgrade readers first.** Keep existing releases, secrets and asset URLs
   available. Use the matching Host or Cloud transport for each receiver.
   The Next.js example uses Next 16.4.6 and React 19. A receiver only
   needs the framework adapter and its runtime dependencies. Publisher and
   the S3 client can stay in the worker.
3. **Update WordPress and then the producer.** The example requires
   `crosswind/wordpress` 0.2.0 for the inventory and paired catalog.
   Version 0.1.0 lacks those APIs. Sites using both publishers can call `separateManagedCatalog()`
   to keep their authenticated reads and retries independent. Take a fresh full snapshot before sending deltas.
   Opt into the [one-request read](packages/cloud/PAGES.md#one-request-for-a-public-wordpress-page)
   only after registering the public page callback. Keep the separate reader
   for older transports and enforce the same visibility rules in both.
4. **Prepare a new release ID.** Keep the default Tailwind 3.4.4 separator
   `:`. Test the [4.3.5 preview](packages/compiler/README.md#try-tailwind-435)
   separately. Leave `styleInputs` unset until you have verified that the
   [selector only uses the declared inputs](packages/host/README.md#reuse-verified-css-on-text-edits).
5. **Check the new deployment before switching traffic.** Save a page,
   compare its revision with the manifest, check every receiver and load
   the page without JavaScript. Repeat on the old deployment with current
   content. If rollback would drop a block, keep the working deployment
   live and fix the mapping first. [Exercise the rollback](examples/wordpress-next/RELEASE.md).

### Changes for developers and operators

- Use Node 24.15.0 or a newer 24.x patch for the compiler, Host and Cloak.
  The Tailwind 3 compiler uses cssnano 10.3.0 to avoid shipping the old SVG
  parser dependencies. Minified bytes can change. Build a new release and
  keep the previous CSS URLs available for open tabs.

- Tailpack can demonstrate a selection, explain a class and reuse a catalog
  after removing the original sources. The npm wrapper and platform packages
  can be reviewed independently of the service.
- The local CLI reads a typed renderer registry. Field Notes uses
  [one declaration](examples/wordpress-next/components/registry.mjs) for
  rendering, Tailpack entries and selection. `resolveEntries` is exported
  from `@crosswindcss/cli`.
- A stale WordPress writer gets HTTP 409 if another save wins. A title edit
  can reuse verified CSS while advancing the page revision and delivering
  fresh notifications.
- Operator status separates process health, manifest readiness and receiver
  acknowledgement. An active stylesheet link and matching bytes establish
  CSS delivery. Confirm the page revision independently.
- Contributors should use Node 24 and pnpm 12.16.1. Release verification
  compares source and npm contents with the reviewed Git revision and checks
  each included executable against its package manifest.
