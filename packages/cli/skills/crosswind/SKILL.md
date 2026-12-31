---
name: crosswind
description: Configure and operate Crosswind managed CSS using its public CLI, content snapshot API, and frontend adapters. Use for connecting a project, publishing compiler releases, verifying delivery, or building a custom Crosswind adapter.
---

# Crosswind managed CSS

Use the public `crosswind` command or the REST API for project creation and management.
Use browser interaction for sign-in approval when needed. The private Cloud repository
and operator CLI are not customer dependencies. Run `crosswind capabilities --json` and
`crosswind help cloud` for the installed command surface.

The CLI links a folder and makes explicit API requests. It does not discover a
framework, infer class coverage, install packages, or edit application code.
Configure application code yourself within the user's requested scope.

## Link and authenticate

Check that `@crosswindcss/cli` is available in the npm registry before installing
it globally with `npm install -g @crosswindcss/cli`. If it has not been published,
use the REST API or a reviewed local checkout of the CLI. The cloud operator supplies
the dashboard URL. Run `crosswind login --dashboard <url>` for browser approval.
A revocable session lasts 90 days. Never read or print its saved token.
For unattended work, supply `CROSSWIND_TOKEN` privately. Select the service with
`--api` or `CROSSWIND_API_URL`. Pass `--non-interactive --json` and read the
single result. Use `error.code` for failures. Automation must supply the full
production `--scope` explicitly for changes and diagnostics.

Select the exact organization/project/environment. Do not infer production from
a branch name. `crosswind whoami --json` lists current account access.

```sh
crosswind connect --directory /path/to/app --scope org/site/staging --non-interactive --json
crosswind status --directory /path/to/app --json
```

The only generated project file is `crosswind.cloud.json`: version 1, API URL,
optional dashboard URL, and `scope: {org, site, environment}`. It contains no secrets
and can be committed. Use `--replace` only to deliberately change an existing binding.

Create projects programmatically using an authorized account session:

```sh
crosswind project create --org agency --name "Example site" --site example \
  --environment staging --request-id example-create-request-001 --json
```

Choose an explicit unique request ID (16–128 letters, digits, underscores or hyphens)
and reuse it with identical inputs after a timeout. The same rule applies to
`environment create`. Creation requires organization owner/creator rights;
an environment-scoped credential cannot create projects. Optional `--website-url`
and `--notification-url` values must be environment-specific.

## Configure connections

Website URL, revalidation URL, content endpoint and secret values belong to the
selected environment. URLs can be entered at creation or later in Settings.
Use the full HTTPS URL, including the deployed route. Crosswind does not manage DNS
or host the frontend. Cloud endpoints reject private addresses and redirects.

Create separate `read`, `content`, and `release` credentials. For example:

```sh
crosswind token create --permission content --label cms --output /private/cms-token
crosswind settings --website-url https://staging.example.com \
  --notification-url https://staging.example.com/api/crosswind \
  --notification-secret-env CROSSWIND_NOTIFICATION_SECRET
```

Token files are created with mode 0600. Settings secret flags name environment
variables; they do not contain secret values. Keep CMS secrets in the CMS server,
frontend read/signing secrets in the frontend server, and release tokens in CI.
Do not reuse a developer login token for a deployed application.

Machine credentials expire after 90 days by default (maximum 365) and are not
automatically rotated. When supported by the service, use `crosswind token create
--permission content --label cms --never-expires --output /private/cms-token`
to create a credential that remains valid until revoked, without a renewal job or
hosting-specific integration. The option also supports `read` and `release`,
but not administrator credentials. Use a separate least-privilege credential per
consumer and environment; store it securely and revoke it if exposed or retired.
Existing credentials retain their expiration until replaced. With an admin session,
`crosswind token check --days 30
--json` checks all pages and exits nonzero for expired or soon-expiring tokens;
it skips credentials without an expiry.
`crosswind token list --json` lists one page and `--before` fetches the next.
When the service has enabled expiry monitoring, `crosswind token monitor`
enrolls older credentials in its alerts. New tokens are enrolled at creation.
Revoke retired expired credentials to clear them from future checks.
An expired content token stops CMS events, a release token stops CI publishing,
and a read token stops fresh frontend manifest reads. Previously published CSS
remains available. Create a replacement in a private file, update its consumer's
secret store, verify delivery, then revoke the old token. A scheduler can alert
on the check; keep any administrator credential it uses private.

When supported by the service, `crosswind identity vercel --team <slug> --project
<name> --team-id <id> --project-id <id> --vercel-environment <preview|production>`
binds a Vercel workload to this Crosswind environment for read access. Install
`@vercel/oidc` 3.7.0 or newer and pass the server-only callback
`() => getVercelOidcToken({ audience: "https://crosswindcss.com" })` to the Next
adapter. Enable Vercel OIDC and verify manifest reads before retiring the old read token. This does not
rotate CMS tokens or the notification signing secret. Do not infer these IDs from
untrusted content or automatically change a project's configuration.

### Content contract

Use `crosswind/wordpress` for WordPress. The npm readers each have a matching
package, such as `import { sanity, syncContent } from "@crosswindcss/sanity"`.
For Contentful, Strapi 5, Payload 3 and Storyblok, use `@crosswindcss/contentful`,
`@crosswindcss/strapi`, `@crosswindcss/payload` or `@crosswindcss/storyblok`.
Choose the published collections, locales, class fields and relation depth.
Install `@crosswindcss/cms` in the compiler project and use `createSelector` from
`@crosswindcss/cms/selector` to map document and block types to catalog entries.
Run your adapter's `syncContent` in a scheduled or publish-triggered job with a
persistent SQLite file. An existing durable queue can use its `readSnapshot`.

Custom adapters implement the same snapshot contract:

```json
{
  "version": 1,
  "site": "site",
  "siteId": "cms-installation",
  "contentRevision": "revision-1",
  "sourceSequence": 1,
  "documents": []
}
```

Replace the empty documents example with a complete inventory of published content.
The snapshot site must equal the cloud project identifier. The siteId identifies
the CMS installation/subsite. A compiler selector determines the documents' shape.
Do not assume a framework or CMS name proves selector coverage.

Persist the source sequence and pending snapshot/event in the content source.
Increase the sequence for new content. Retry an accepted revision with exactly
the same bytes and sequence. Never truncate snapshots to meet the 4 MiB limit.
Keep drafts/private content out of a published-content source.

Push: `crosswind snapshot --file snapshot.json --sequence <n> --json`, or use
`CloudClient.pushSnapshot(bytes, sequence)` from `@crosswindcss/cloud`.

Pull: enroll `contentUrl`, optional `contentSecret`, and `contentAuth` (`bearer` or
`crosswind-token`). The GET response includes sourceSequence. After a save, call
`POST /v1/orgs/{org}/sites/{site}/environments/{environment}/events` with
`{"sequence":n}` and a content credential. Retry durably after failure.
`crosswind event --sequence <n> --json` makes the same request.

WordPress: register `Catalog::make()->site(...)->token(catalogReadSecret)` then
`->managed(apiUrl, org, environment, contentToken, expectedHomeUrl)->register()`.
Supply `blockParser()` for custom blocks. The library exposes the complete
`/wp-json/crosswind/catalog` endpoint, manages source sequences, and retries save
events. Configure `contentAuth: crosswind-token` and the separate catalog read
secret in the cloud. Use a real cron runner. Store all credentials and the expected
CMS URL outside the copied database. After a restore, call `resync(n)` with a
sequence above the cloud's accepted value. Do not enable `publishing(true)` until
you intend to replace the previous publication-before-revalidation workflow.

### Frontend contract

For Next.js 16+ App Router, install `@crosswindcss/next`. Create a server-only module with
`createCrosswind` from `@crosswindcss/next/cloud`. Pass explicit `apiUrl`, `scope`,
`release`, `assetOrigin`, `readToken`, and `notificationSecret`. Export its `POST`
handler from the chosen route. Use the public CSS origin supplied by Crosswind Cloud.
Deploy the receiver and test its signed challenge first. After the first CSS
publication, in the root layout, pass the result of
`readManifest()` to `CrosswindStyles` from `@crosswindcss/next`.

For Astro, SvelteKit, TanStack Start, Nuxt with Nitro 2, React Router framework mode, or Remix v2,
import `createCrosswind` from the corresponding npm package. Choose `@crosswindcss/astro`,
`@crosswindcss/sveltekit`, `@crosswindcss/tanstack-start`, `@crosswindcss/nuxt`, `@crosswindcss/react-router`
or `@crosswindcss/remix`. Each package's README shows its server module, stylesheet
render and POST route. Wire `revalidate` to the application's HTML cache when it
caches rendered pages.

For additional frameworks, use `CloudClient.manifest(release, assetOrigin)` and
`receiveManagedNotification(request, options)` from `@crosswindcss/cloud`. Supply
`secret`, `scope`, `release`, `assetOrigin`, `readManifest`, and a `revalidate` callback.
The callback invalidates the framework's actual HTML/data cache. Render cssUrl as
a real stylesheet link. Keep the manifest reader and credentials server-only.
Never trust a notification's embedded manifest instead of an authoritative read.

The receiver helper also handles signed `crosswind.connection.check` requests.
A check echoes its challenge after signature and scope validation. It must not
publish content or invalidate caches. Custom non-JS receivers use the same contract:
HMAC-SHA256 of `timestamp + "." + exactBody`, headers `X-Crosswind-Timestamp` and
`X-Crosswind-Signature: v1=<hex>`, five-minute clock window, version 1, expected
scope, response `{"ok":true,"challenge":"<received challenge>"}`.

## Build and publish

Install `@crosswindcss/compiler` as a development dependency for the build helper.
The application owns its class catalog and content selector. Crosswind does not
infer them. An existing build produces a version 1 `crosswind-compiler` artifact
with `site`, `release`, `catalog.entries`, `css`, `compiler.tailwind` and
`runtime` (CommonJS source exporting `select(snapshot)`). Tailwind 3.4.4
uses `runtime.config` with the default `:` separator. For Tailwind 4.3.5 use
`--tailwind 4.3.5` on the artifact command, configure the theme and plugins in
CSS and omit `runtime.config`. Confirm executor support on staging first.
Selection returns `{entries: [...], candidates: [...]}`. Map both lists to this project.

```sh
pnpm exec crosswind-compiler artifact --catalog dist/catalog.json --runtime crosswind-runtime.cjs --css input.css --site <site> --release <id> --output dist/compiler.json
pnpm exec crosswind-compiler prepare --file dist/compiler.json --lockfile pnpm-lock.yaml --output release.json
crosswind publish --file release.json --activate --json
```

The project-local compiler packages the artifact's dependency closure. Cloud execution supports
portable JavaScript and Node 24, with a 32 MiB package limit. Unsupported Tailwind
versions/native modules need cloud runtime support. Do not silently substitute versions.
Use the same immutable release ID for the CSS compiler and deployed frontend.
The customer's existing build process deploys their website.
The artifact command combines explicitly supplied inputs. Ensure runtime dependencies
are resolvable from the artifact output directory when preparing the release.

Once the environment has a snapshot, use
`crosswind publish --file release.json --activate --wait --json` to gate a
frontend deploy on verified CSS. Read `publication.manifest` on success.
Use `crosswind job <id> --wait --json` to follow an existing job. Both waits
exit nonzero on failure, supersession or timeout. `--timeout <seconds>` defaults to 300.

Use `crosswind jobs` and `crosswind attempts <id>` to inspect publication.
During overlap an administrator can set a deployment's receiver with
`crosswind activate <id> --notification-url <url>`. Check each destination
with `crosswind status --release <id>`. Fix failed routes and use
`crosswind notify <job-id>` to retry outstanding deliveries.
Use `crosswind usage --json` for allocation limits. Private inputs and public
CSS count toward cumulative reservations.

## Verify and report

Use a linked staging folder or explicit `--api` and `--scope`. A read credential
can inspect status. An owner runs diagnostics, including missing checks during
verification. Keep that credential separate from the deployed frontend.

```sh
crosswind doctor --check content --json
crosswind cms status --json
crosswind doctor --check receiver --json
```

Skip the content probe for push-only sources. A probe reads the inventory and
a signed challenge tests the receiver. Neither submits content. If Cloud is
waiting for a first snapshot, trigger the CMS sync or send a complete snapshot.
Compare the last accepted sequence with the last successful probe. Investigate
the retry queue or a restored CMS before reusing a sequence.

After deployment, verify the exact release and candidate page.

```sh
crosswind status --release "$RELEASE" --json
crosswind verify --release "$RELEASE" --url "$CANDIDATE_URL" --wait --json
```

Use a final HTTPS page on the website or a receiver origin enrolled for that
release. Exclude credentials, query strings and fragments. Check the job,
generation, public CSS, each receiver receipt and the candidate's initial HTML
and linked CSS bytes. A timeout returns the last known progress and `resume`.
Check the target before resuming. Run verification again for a superseding edit.
Keep protected previews private. Report a blocked check and use an authorized
browser for visual verification. A stylesheet check alone cannot prove rendering.

On staging, run `crosswind doctor --check live --release "$RELEASE"`.
Save test content through the CMS, wait for publication and delivery, then
run `crosswind doctor --check frontend --release "$RELEASE"`. Check the watch
with `crosswind status --release "$RELEASE" --json`. Require a newer generation,
delivery and a fresh website check. Undo the test edit. Keep cloned sites
isolated from production credentials.

## Roll back a release

Read `crosswind retirement-policy get --json` first. Retiring a release removes
its receiver override. An administrator can restore it with `--notification-url`
on `crosswind rollback <id>`. The command leaves routing and CMS data untouched.

- In manual mode (`keep: null`), rollback activates the selected release
  exclusively. Confirm the intended retirement of other active releases before
  running it. The CLI assumes manual mode on older services without a policy route.
- With a numeric `keep`, rollback returns `prepared: true` and keeps the live
  releases active. Wait for publication and verify the rollback deployment.
  Begin the cutover before changing traffic. Switch routing, check the website
  and then complete the cutover with the same release and operation ID.

```sh
crosswind cutover begin "$RELEASE" --operation "$OPERATION"
# Switch routing through the deployment provider and verify the live website.
crosswind cutover complete "$RELEASE" --operation "$OPERATION"
```

After an interruption, inspect the policy and actual routing. Complete the same
operation if the target is live. Otherwise restore and verify the previous route
before `crosswind cutover cancel "$RELEASE" --operation "$OPERATION"`.
Keep a dedicated receiver for each retained preview.
