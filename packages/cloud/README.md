# @crosswindcss/cloud

A server-side JavaScript client for Cloud and self-hosted CSS delivery. Node.js 22 or newer.
No framework detection, configuration rewrites, or cloud-provider credentials.

For coordinated WordPress delivery, [prepare the build fallback](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/FALLBACK.md)
and [load each page with its stylesheet](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/PAGES.md). The server-side
`@crosswindcss/cloud/delivery` entry point also exports `createAssetHandler`
for a same-origin CSS route. [Next.js walkthrough](https://github.com/crosswind-labs/crosswind/blob/main/packages/next/DELIVERY.md)

Framework adapters use `createFrontend(options)` from `@crosswindcss/cloud/frontend` to read a verified stylesheet and receive signed notifications. CMS adapters use the Cloud client to send snapshots. [Framework and CMS packages](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md)

## Choose a receiver

Every framework adapter accepts `transport: "host"` for self-hosted delivery.
Omit `transport` or set it to `"cloud"` for the managed API. Each receiver
accepts only its configured signature headers and message format. The
server checks the site and release, reads the authoritative manifest and
waits for `revalidate` to finish before acknowledging a publication.

For a generic Host catalog, supply the content endpoint used by your worker.
For paired WordPress, replace `catalogUrl` with `cmsUrl` set to the WordPress
home URL. WordPress must publish a managed sequence and a scoped CSS path.
Use a separate Host token of at least 32 characters for each environment.
Keep it on the server. The Host v1 sender uses this token to sign notices.
Cloud uses its own notification secret. Host catalog responses can include
up to 2 MiB of manifest JSON. Signed Host notifications can be at most 2 KiB.

```js
import { createTransport } from "@crosswindcss/cloud/frontend";

const { readManifest, receive } = createTransport({
  transport: "host",
  scope: { org: "agency", site: "example", environment: "staging" },
  catalogUrl: "https://cms.example.com/wp-json/crosswind/catalog",
  catalogToken: process.env.CROSSWIND_CATALOG_TOKEN,
  release: process.env.CROSSWIND_RELEASE,
  assetOrigin: "https://css.example.com",
  revalidate: async (manifest) => purgePagesFor(manifest.release),
});

export const POST = receive;
export const stylesheet = async () => (await readManifest()).cssUrl;
```

Use your cache invalidation function for `purgePagesFor`. The receiver
rejects mismatched senders before fetching anything. For a publishing
application using Next.js, the [paired guide](https://github.com/crosswind-labs/crosswind/blob/main/packages/next/DELIVERY.md)
shows how to configure the mirror and cache updates together.

## Use the Cloud API

```js
import { CloudClient, receiveManagedNotification } from "@crosswindcss/cloud";
const scope = { org: "agency", site: "example", environment: "staging" };
const client = new CloudClient({
  apiUrl: process.env.CROSSWIND_API_URL,
  token: process.env.CROSSWIND_READ_TOKEN,
  scope,
});
const manifest = await client.manifest(
  "your-immutable-release",
  "https://css.example.com",
);
```

Render `manifest.cssUrl` as a stylesheet link. `manifest()` validates release,
site, generation, publication, byte limits and the expected asset origin. It reads
without an HTTP cache. Keep read credentials in the server environment.
Use `manifest.bytes` for the uncompressed size. A managed manifest can omit
`gzipBytes` and `brotliBytes`. The client checks each supplied size and rejects
malformed values with `INVALID_MANIFEST`.

A frontend receiver uses a separate signing secret:

```js
export const POST = (request) =>
  receiveManagedNotification(request, {
    secret: process.env.CROSSWIND_NOTIFICATION_SECRET,
    scope,
    release: "your-immutable-release",
    assetOrigin: "https://css.example.com",
    readManifest: () =>
      client.manifest("your-immutable-release", "https://css.example.com"),
    revalidate: async (manifest) => {
      // Invalidate your framework's real page/data cache here.
    },
  });
```

The helper verifies a five-minute HMAC timestamp window, exact signed bytes, scope
and release. It reads the authoritative manifest rather than trusting an event's
embedded pointer. It acknowledges signed `crosswind.connection.check` requests
without reading a manifest or clearing caches, so setup can test the receiver
before publishing CSS. Real notifications include their full `scope`.

Content adapters use a separate client with a `content` credential:

The client also accepts `token: async () => getToken()` for a server-side
credential provider. It resolves the provider for each API request; protect and
refresh the provider's own credentials, and never return tokens to the browser.
This hook does not itself issue, rotate, or monitor credentials.

```js
await contentClient.pushSnapshot(bytes, persistentSequence);
```

Snapshots must be complete, version 1, no larger than 4 MiB, and contain the correct
site, source siteId, stable contentRevision, documents and sourceSequence. Retry
exactly the same bytes and sequence. Allocate new sequences durably in the CMS.
Alternatively, enroll an authenticated pull endpoint and call `/events` with its
sequence. Neither approach depends on WordPress.

Release clients use `publishRelease(bytes, { activate: true })` with a `release`
credential. Use the project-local `@crosswindcss/compiler` build helper to prepare an artifact, then publish it with the global CLI.
Rerunning the same deployment reuses the registered release when its identifier,
SHA-256 digest and size match. Updated servers skip the file transfer. A changed
file needs a new release identifier. Requested activation still runs on a match.

## Inspect setup and delivery

`client.setup({ release, url })` reads the current job, accepted content,
saved checks and progress for each receiver. Both arguments are optional.
Supply a release when checking a URL or when several releases are active.
Timestamps are milliseconds since the Unix epoch.

```js
const state = await client.setup({ release, url });
console.log(state.job?.id, state.delivery?.delivered, state.delivery?.required);
```

An owner can run `client.check(name, release)` for `content`, `receiver`,
`publication`, `frontend` or `live`. Run `client.check("candidate", release, url)`
to inspect a specific page on an enrolled HTTPS origin. The probe checks its
initial HTML and stylesheet bytes. The live watch requires a later generation,
delivery and a fresh website check. A successful receiver challenge alone never
counts toward delivery. Use `crosswind verify` for the combined deployment check.

Crosswind hosts CSS. Your existing deployment service hosts your website.
Apache-2.0. See LICENSE.
