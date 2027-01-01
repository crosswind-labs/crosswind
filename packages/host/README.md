# @crosswindcss/host

This package manages Crosswind releases, durable jobs, compiler execution, and stylesheet publication. Its self-hosted command is `crosswind-host`. The engine is CMS-agnostic and frontend-framework-agnostic: it does not parse WordPress, ACF, or any other CMS content model.

## Install a compiler release

Build a [portable release](https://github.com/crosswind-labs/crosswind/blob/main/packages/compiler/README.md#build-a-tailwind-3-release) with the
application's lockfile. The authenticated release route accepts the resulting
`crosswind-managed-release` JSON as its `artifact` field. The bundle can be up
to 32 MiB. It includes the selector and compiler needed for later content edits.

For a local check with a trusted release and a saved snapshot, run this in a
Node 24 module.

```js
import { readFile } from "node:fs/promises";
import { ThreadCompiler } from "@crosswindcss/host";
import { validatePackage } from "@crosswindcss/host/package";

const json = async file => JSON.parse(await readFile(file, "utf8"));
const release = validatePackage(await json("dist/release.json"));
const snapshot = await json("snapshot.json");
const result = await new ThreadCompiler().compile(release, snapshot);
console.log(result.css);
```

Host also accepts version 1 `crosswind-compiler` authoring inputs with the
same Tailwind version. These use the installed compiler and keep the existing
3,500,000-byte HTTP request limit. The selector can be synchronous or async.
It returns catalog entries and optional explicit candidates. Mappings, shared
entries and baseline size measurements are optional. For an older input with
unbundled imports, run `crosswind-compiler prepare --resolve-dir DIR` with
the original runtime directory before deployment.

## Adapter boundaries

`Platform` accepts independent adapters for content (`source`), manifests (`manifests`), compiler execution, artifacts, storage, queue delivery, and the publication repository. `CssHost.open` also accepts `source` and `manifests` factories. Each factory receives the enrolled environment.

- `ContentSource.snapshot({ signal })` returns the complete, revisioned content snapshot. Optional `invalidate(operation, { signal })` supports operations that must advance the content revision before publication.
- `ManifestStore.read(release, { signal })` and `write(manifest, { signal })` handle stylesheet pointers. They can use a service-owned store independently of the CMS.
- `HttpContentSource` and `HttpManifestStore` are default adapters for the Crosswind HTTP integration contract. They use `contentUrl` in enrollment (`content_url` in repository rows) and `X-Crosswind-Token`. The snapshot is read from that URL; optional invalidation uses `/invalidate`; manifests use `/manifest`. A CMS adapter implements these routes, or supplies different adapters.

Site IDs can be nonempty strings or positive safe integers. Numeric provider IDs keep their numeric type in HTTP invalidation requests. Provider-specific setup and document traversal stay in adapters.

## Incremental WordPress reads

If your parser can process each post independently, enable
[incremental catalogs](https://github.com/crosswind-labs/crosswind/blob/main/packages/wordpress/INCREMENTAL.md)
in WordPress. Set `"wordpressInventory": true` on that environment in the
configuration you pass to `crosswind-host apply`. New environments default
to full reads. On update, omitting the flag keeps the current setting.
Set it to `false` to resume full reads.

The built-in HTTP adapter fetches the whole inventory on the first read.
On later saves it can request just the changed posts and removals. Your
selector and compiler still receive a complete snapshot. The ordinary
portable compiler release works unchanged.

Each process caches up to 32 inventories with a combined limit of 16 MiB
of serialized documents. A restart, eviction or gap in the WordPress
journal causes a full read. If a patch fails validation, Host asks once
for a full snapshot. Each response and the reconstructed inventory must
fit in 4 MiB. The inventory can contain at most 100,000 documents.

### Concurrent saves

To compile two environments at once, set `"slots": 2` at the top level
of the Host configuration, apply it and restart the serving process.
The default is one slot. Choose a value from 1 to 32 that fits the CPU
and memory available to your compiler threads. Jobs for the same
environment still run one at a time.

## Publication and trust

A job uploads immutable CSS and fetches its public URL before committing the manifest. Set `storage.url` to the public asset base, including when you supply your own disk. The host checks the origin against this setting and rejects redirects. The response must have status 200, a `text/css` media type, the expected byte count and the expected SHA-256 digest. A failed check leaves the old pointer in place.

Set `enabled: false` on an environment to stop new jobs and cancel work in progress. New environments default to enabled. Omit `enabled` on update to keep the previous setting. Use a JSON boolean.

For new CMS integrations, start with [strict block coverage](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md#map-blocks-to-tailpack-entries). Check existing sites in report mode before enabling enforcement. A missing mapping must be fixed in the compiler release or explicitly ignored.

## Check delivery

`crosswind-host status` includes current jobs and recent history. Each job reports `published` and a separate `delivery` with the acknowledged and outstanding URLs. For a particular release, `connector releases/ENV/RELEASE` reports `ready` once the manifest store confirms the CSS. A deployment can build at that point, even while its previous version is still serving traffic.

| Delivery status | Meaning |
| --- | --- |
| `pending` | The host is still waiting for publication or one or more receivers. |
| `acknowledged` | Every registered receiver accepted the signed notification for this publication. |
| `failed` | The stylesheet was published and delivery failed. Check `outstanding` and the job error. |
| `unverified` | A finished job lacks the receipts needed to confirm delivery. This includes older jobs marked successful without receipts. |
| `not_configured` | An operator registered an asset-only release with `frontendUrls: []`. It cannot retire another release. |

A 404, 405 or explicit 409 release mismatch can mean the new frontend is still deploying. The host waits up to an hour by default. Once the deployment is live, an operator can retry a failed delivery for the current generation.

```sh
printf '%s\n' '{"environment":"demo-production","job":"JOB_ID"}' |
  crosswind-host connector retry --data=./data
```

The serving worker checks the content revision and stored manifest. With the same publication it skips compilation, upload and receivers that already acknowledged it. A newer job takes precedence. If a manifest was replaced outside the host, start a new publication.

`CatalogPublication.publish` requires configured receivers and their receipts. `CatalogPublication.verify` separately checks a public HTML page on an enrolled origin. It reads up to 1 MiB of HTML, finds an active stylesheet link and verifies the exact bytes served at the published URL or same-origin `/crosswind-assets/{release}/{hash}.css` mirror. The observation records the release, hash, linked URL and time. Check computed styles separately in a browser.

Render `data-crosswind-revision` on `html`, `body` or `main` using the publication revision that the page requires. The Field Notes `main[data-revision]` marker also works. A stale or conflicting marker fails verification. Without a marker, `data.observed.content` remains `"unverified"` even when the CSS matches. Set `target.requirePageRevision` to `true` to require that evidence for a deployment.

If a title edit can change the page independently of the published styles, render `data-crosswind-page-revision` from the same snapshot as the page body. Pass the expected page revision as `target.pageRevision`. Missing or stale page evidence fails verification even when the publication revision matches. Only a verified page revision appears in `data.observed.pageRevision`.

## Worker limits

The default compilation deadline is 60 seconds. Set `compileTimeoutMs` in the host configuration and restart the serving process to change it. Lease renewals cannot extend it. The worker cancels stale work when it sees a newer generation and requeues interrupted work on shutdown. Check the job phase and error before retrying a deterministic compiler failure. Transient transport failures get up to five attempts. Custom adapters can mark a temporary error with `retryable: true` and should honor the supplied abort signal.

The self-hosted `ThreadCompiler` executes trusted release code in a worker thread so compilation does not block HTTP notifications. It is not a security boundary for customer code. A managed multi-tenant service must supply an isolated compiler and conditional hosted manifest/repository adapters. The local HTTP manifest write and SQL checkpoint are separate operations; they are not an atomic distributed commit.

```sh
node --test test/*.test.mjs
```

Set `CROSSWIND_TEST_POSTGRES` to run the optional database migration and concurrency check. Set `PLATFORM_TEST_DATABASE_URL` to run the platform behavior suite against Postgres as well as SQLite. Use a test database where the test role can create schemas. Each case creates and removes a unique schema to isolate the queue and worker leases.

Fair Source under BUSL-1.1 with the Crosswind Additional Use Grant; each version becomes Apache-2.0 two years after first public distribution. See [LICENSE](LICENSE). Use Node.js 24.15.0 or later on the 24.x line, or Node.js 26 or later.

### Reuse verified CSS on text edits

A prepared release can set `styleInputs` to `"blocks-and-candidates-v1"`
when its selector and theme are deterministic and only the normalized
document types, locales, blocks and candidates affect the result. Leave it
unset if page IDs, metadata, clock time or any other input can affect CSS.
Raw compiler inputs, inventories with variants and snapshots with publishing
disabled bypass the cache. Custom compilers that return extra metadata also
bypass the cache so each publication gets its own page and document details.

Each worker remembers the latest verified CSS for each environment and
release artifact. The cache holds up to 128 entries and 16 MiB. Every save
still publishes the current content revision, verifies the public bytes
and notifies receivers. A restart or eviction costs one compile.

The operator's `status` command checks active manifests and reports
`manifest_mismatch` or `manifest_unavailable` when the stored release
cannot be confirmed. The public `GET /status` reports worker and queue
health only. Its `readiness` stays `unchecked` because a health probe
doesn't read customer sites.
