# Release checklist

Use the self-hosted example to qualify the WordPress and Next.js packages
together. A passing run covers the public package interfaces and the specific
versions in this directory. It does not certify a hosting provider.

## Test an install

From the repository root with the [prerequisites](README.md#install) installed,
run the same check as the WordPress and Next.js workflow.

```sh
pnpm install --frozen-lockfile
node scripts/test-reference.mjs --install-browser --bundle
```

The runner copies the tracked example into a temporary directory, packs the
seven Crosswind packages, checks the published Tailpack launcher and native
archive against `tailpackSha256` in `versions.json`, and archives the Composer adapter. It creates the bundle **before** installing dependencies,
extracts it into an empty folder, then runs the file fixture and the full test.
Only a successful run keeps the bundle. Check the digest in
`examples/wordpress-next/test-results/archives.json` against the tarball.

For a release, update [versions.json](versions.json) with exact package versions
and regenerate both locks from those archives. When upgrading Tailpack,
copy all six archive digests from the verified standalone release. The Composer version must
include `Catalog::publishing(paired: true)`. The local `dev-reference` alias
lets Composer install the unpacked library regardless of its source.
After all packages have been published, select **registry** in the workflow
or run the following command from the repository root.

```sh
node scripts/test-reference.mjs --registry
```

This fetches versioned packages from npm and Packagist in a new directory.
A missing release fails the check. Keep `registry.json` from `test-results/`
with the release evidence. Never substitute the source registry in the
example root for this result.

## How the local Host is wired

[The lab](scripts/lab.mjs) generates separate addresses and secrets for each
run. [The Host configuration](scripts/host.mjs) uses a single Node 24 worker,
SQLite and a disk with create-only writes. The worker reads the WordPress
catalog with `X-Crosswind-Token`. The same site token signs Host notifications.
The Next.js server reads the authoritative catalog manifest after verifying
the event. It never follows an asset URL supplied by a webhook.

1. Register the compiler artifact for `notes-staging` with an empty receiver
   list. The first WordPress save queues a complete inventory pull. Wait for
   the Host to verify the public CSS URL and commit its manifest.
2. Set `CROSSWIND_RELEASE` to the exact artifact ID during build and runtime.
   `npm run build` verifies and mirrors that release before `next build`.
3. Register the candidate's own `/api/crosswind` URL for the release, then
   request publication. Check the current job and every required receiver.
   A verified asset alone only means the frontend can build.
4. [Check the candidate](scripts/cutover.mjs) at its deployment URL. Compare
   job, revision, release, build ID and CSS hash. Read the job again after the
   browser check. If anything changed, start over. The test switches a local
   proxy and verifies the same page through the proxy.

For a persistent site, use a supervised Host process with a private data
directory, HTTPS endpoints and trusted compiler inputs. Keep the local PHP
server, test hooks, loopback exceptions and trusted connector calls inside
the lab. Replace the test disk with persistent storage. Its public URL must
be `{origin}/{org}/{site}/{environment}/{release}/{hash}.css`, returning
the original bytes as `text/css` without redirects. Keep release-specific
URLs reachable through the rollback window.

Run WordPress cron independently of visits so the durable outbox retries.
Check `/status` for queued, running, failed and unacknowledged work. When a
receiver fails, fix that endpoint and retry the current job. If the inventory
has moved ahead, publish the latest revision instead.

For a consistent backup, stop the worker, snapshot its entire private data
directory including keys and SQLite files, and restart it under supervision.
Keep the WordPress database, uploads and immutable objects in the same recovery
plan. Test restores with traffic and notifications isolated. Check the site
binding and sequence before replaying any events. Restore the current inventory,
publish for each active release and repeat the candidate checks before cutover.

## Managed staging exercise

This transport still needs a separate staging run. Use a disposable HTTPS
WordPress site and deployment URLs owned by your team. Do not point the local
fault injector at a remote site. The local test never contacts a managed API.

1. With a compatible Crosswind CLI, sign in and link a fresh **staging**
   environment. Verify the linked scope before changing settings. Set
   `CROSSWIND_TRANSPORT=cloud` in WordPress and Next.js. Supply the actual
   service API and asset origins from that environment.
2. Install the locked PHP adapter, copy the two files in `wordpress/` into
   `wp-content/mu-plugins/` and point `FIELD_AUTOLOAD` at Composer's absolute
   autoloader path outside the web root. Use a single site with pretty
   permalinks and public uploads. Create the [three pages](fixtures/pages.json)
   with the listed slugs and blocks. Keep the Hero unused.
3. Configure only the variables each server consumes. [The template](.env.example)
   lists the names. Use server settings or a secrets manager. No secret belongs
   in a browser variable, frontend bundle or copied database.

| Where | Settings |
| --- | --- |
| Both servers | Transport, org, site, environment, exact CMS home URL, API URL and asset origin |
| WordPress | `CROSSWIND_CONTENT_TOKEN` scoped to content, a separate random `CROSSWIND_CATALOG_TOKEN` and the derived `CROSSWIND_DELIVERY_TOKEN` |
| Next.js build and server | `CROSSWIND_READ_TOKEN` scoped to reads, `CROSSWIND_NOTIFICATION_SECRET` and `CROSSWIND_RELEASE` |
| Release job | `CROSSWIND_TOKEN` scoped to release operations, plus the site identifier |

Use at least 32 random bytes for each secret. Derive WordPress's delivery
token with `hash_hmac('sha256', 'crosswind-wordpress-delivery-v1', $notificationSecret)`.
Keep the signing key on the receiver and service. When rotating, install the
replacement on both sides, verify a signed save and confirm the mirror before
revoking the old credential.

From the linked directory, configure the staging pull and signing key as
an operator. Use a deployment-specific HTTPS receiver URL.

```sh
crosswind status --json
crosswind settings --website-url "$CANDIDATE_URL" \
  --content-url "$CROSSWIND_CMS_URL/wp-json/crosswind/catalog" \
  --content-auth crosswind-token --content-secret-env CROSSWIND_CATALOG_TOKEN \
  --notification-url "$CANDIDATE_URL/api/crosswind" \
  --notification-secret-env CROSSWIND_NOTIFICATION_SECRET
```

Save a fixture page after enrollment and check that the staging service pulled
the inventory. Prepare and publish the release with the release credential.

```sh
export CROSSWIND_RELEASE="$(node scripts/compiler.mjs release)"
crosswind publish --file ".crosswind/$CROSSWIND_RELEASE.json" --activate --wait --json
npm run build
```

Deploy that build at the candidate URL with the same release and server
settings. Check `crosswind jobs --json` and `crosswind doctor --release
"$CROSSWIND_RELEASE" --json`. Retry an outstanding notification for the
current publication with `crosswind notify <job-id>`. Check the public
route separately. Use environment-specific credentials and fresh publication
evidence for any subsequent production deployment.

## What to verify before routing traffic

| Exercise | Pass condition |
| --- | --- |
| Insert Hero in the editor | At 390 and 1280 px the grid, spacing, hover and disabled styles work, including navigation without JavaScript. The build ID stays fixed. |
| Edit only the title | The title and revision advance with the same stylesheet URL. |
| Share, remove and undo | One remaining Hero keeps its rules. Removing the last drops them. Undo restores the same bytes. |
| Stop the worker and save twice | A retained page keeps its matching stylesheet. The second save wins after retry. A late manifest write cannot replace it. |
| Interrupt a read | A mixed read returns 409. A cold route reaches the bounded retry response. Removing public access suppresses the retained page. |
| Break the media type, bytes or mirror | The affected pointer stays on its last verified publication. A valid upstream object alone cannot advance WordPress. |
| Fail one receiver | Other endpoints succeed. Retry completes delivery without repeating successful work. |
| Keep A live while deploying B | Both receive new edits at distinct URLs. A rejects B's signed event. Older job evidence cannot authorize the switch. |
| Add a block missing from A | Rollback reports the exact page and block. B keeps traffic until A passes against the current inventory. |
| Switch to source CSS | Fresh and warm builds work with publication unavailable. Check the old tab, a cold route and native WordPress revalidation. |

For the last exercise, set both servers to `CROSSWIND_TRANSPORT=source`.
Set `FIELD_REVALIDATE_URL` to the new deployment's `/api/revalidate` route
and share a fresh `FIELD_REVALIDATE_TOKEN` between WordPress and Next.js.
Build from [the full source configuration](source.cjs), which includes the
editor's permitted spacing. Keep serving old asset URLs. Re-enable the original
transport, restore the initial pages, save to advance the inventory and verify
a new publication before routing back. Check both deployments, the WordPress
outbox and the current Host queues. Keep the redacted report by revision.

## Profile page reads and saves

After installing the archive, run `npm run benchmark` in a separate, clean
example directory with Docker running. The command starts two production
builds and an isolated WordPress database. It measures 40 warm requests per
mode and 20 edits per kind, alternating modes. It writes the routes, individual
measurements, median and p95 to `test-results/performance.json`.

The command fails if a warm page takes more than one WordPress request, a title
edit recompiles, a layout change skips compilation, or the current title and
CSS digest fail to match. Timings start at the local save call and include
polling for acknowledgement. For hosted runs also measure editor latency,
queue age, cold reads and browser rendering separately.
