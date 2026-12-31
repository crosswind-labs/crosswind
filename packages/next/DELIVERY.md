# Serve a WordPress page with its own CSS

Use this path when rendering a new block with yesterday's CSS would break a page.
A request reads WordPress and returns the page and its matching stylesheet
together. The build and the signed receiver read from Cloud or the Host
catalog. Ordinary visits use WordPress, the deployment's static files and
the site's own CSS route.

The [simple link](https://github.com/crosswind-labs/crosswind/blob/main/packages/next/README.md#managed-service-app-router) is enough if your HTML
and CSS can update separately. Remove that layout link on coordinated pages.

## Prepare WordPress and the build

Use the Node.js runtime with Next.js 16 and React 19. Install both packages in
the application since the build script imports the transport directly.

```sh
npm install @crosswindcss/next @crosswindcss/cloud server-only
```

1. [Register ManagedDelivery](https://github.com/crosswind-labs/crosswind/blob/main/packages/wordpress/DELIVERY.md)
   alongside the WordPress content source. Confirm that WordPress can serve CSS
   from its public uploads directory. Use a different signing secret per site
   and environment. Keep the derived WordPress credential on the server.
2. Publish the application release and the first WordPress snapshot. Start with
   an explicit release ID. Use the same scope, release, CMS home URL and public
   asset origin at build time and at runtime.
3. Supply these settings in the server environment. Keep this file out of client
   components. The asset origin is the HTTPS origin without a path. For multisite
   add `siteId` with the enrolled numeric blog ID.

```js
// crosswind.config.mjs
/** @param {string} name */
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} on the server.`);
  return value;
}

export const config = {
  scope: { org: "agency", site: "example", environment: "staging" },
  release: required("CROSSWIND_RELEASE"),
  cmsUrl: required("CROSSWIND_CMS_URL"),
  apiUrl: required("CROSSWIND_API_URL"),
  assetOrigin: required("CROSSWIND_ASSET_ORIGIN"),
  readToken: required("CROSSWIND_READ_TOKEN"),
  notificationSecret: required("CROSSWIND_NOTIFICATION_SECRET"),
};
```

For self-hosted WordPress, replace `apiUrl` and `readToken` with
`transport: "host"` and `catalogToken: required("CROSSWIND_CATALOG_TOKEN")`.
Enable paired publication on the WordPress catalog. Use a different secret
for `notificationSecret`, which authorizes the WordPress mirror. The application
and build below work with both configurations.

```js
// prepare-css.mjs
import { createTransport } from "@crosswindcss/cloud/frontend";
import { createWordPressDelivery } from "@crosswindcss/cloud/delivery";
import { prepareFallback } from "@crosswindcss/cloud/fallback";
import { config } from "./crosswind.config.mjs";

await prepareFallback({
  delivery: createWordPressDelivery(config),
  readManifest: createTransport(config).readManifest,
});
```

Run `node prepare-css.mjs && next build` from an npm script with those variables
already set. The build waits for the current revision, verifies the WordPress
mirror and writes `public/crosswind-assets/<release>/<sha256>.css` and
`.crosswind/fallback.json`. Keep generated files out of version control. Include
the public directory with each deployment, including standalone Node deployments.
Import the JSON only on the server. A failed preparation stops the build.
[Fallback format and failure handling](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/FALLBACK.md)

## Wire the server once

The examples below use `@/*` for `src/*`. Use the same module for page reads,
notifications and asset routing. The adapter checks the build metadata against
the configured deployment and pins the mirror directory.

```ts
// src/lib/crosswind.ts
import "server-only";
import { createWordPressCrosswind } from "@crosswindcss/next/delivery";
import { config } from "../../crosswind.config.mjs";
import fallback from "../../.crosswind/fallback.json";

export const crosswind = createWordPressCrosswind({
  ...config,
  fallback,
  waitMs: 1000,
  retain: { maxAgeMs: 60_000 },
});
```

```ts
// src/app/api/crosswind/route.ts
import { crosswind } from "@/lib/crosswind";
export const POST = crosswind.POST;
```

```ts
// src/app/crosswind-assets/[release]/[file]/route.ts
import { crosswind } from "@/lib/crosswind";
export const GET = crosswind.asset;
export const HEAD = crosswind.asset;
```

Register `/api/crosswind` as the release's signed receiver. On a valid notice
it reads the current manifest from the selected transport, asks WordPress to verify and store it,
then runs any `beforeRevalidate` hook and invalidates the configured Next paths.
An old notification cannot choose the CSS. A rejected mirror leaves the
receiver retryable. Make any additional purge hook safe to repeat.

Serve exact files in `public` first. The dynamic route also handles assets from
later saves and earlier deployments. It fetches only the requested release and
digest under the pinned directory. It returns verified CSS with a one-year
immutable cache lifetime. Failed verification returns a non-cacheable 503.
Exclude this route from authentication redirects and locale rewrites.

## Load page data and CSS together

Implement `readPageWithRevision` against your own content endpoint. WordPress
can [wrap your read in `pageSnapshot`](https://github.com/crosswind-labs/crosswind/blob/main/packages/wordpress/DELIVERY.md#serve-the-matching-page)
to attach the required CSS revision. Bypass stale content caches, forward the
abort signal and enforce access on every read. Return a snapshot with `data.title`
or `null` when the visitor has no access. If a save interrupted the CMS read
(HTTP 409), throw `new PagePendingError()` to return the retry response below.

```tsx
// src/app/page.tsx
import { notFound } from "next/navigation";
import { CrosswindStyles } from "@crosswindcss/next";
import { crosswind } from "@/lib/crosswind";
import { readPageWithRevision } from "@/lib/content";

export const dynamic = "force-dynamic";

export default async function Page() {
  const pair = await crosswind.loadPage({
    route: "/",
    locale: "en",
    load: ({ signal }) => readPageWithRevision("/", signal),
  });
  if (!pair) notFound();
  return (
    <>
      <CrosswindStyles manifest={pair.manifest} />
      <h1 className="hero">{pair.data.title}</h1>
    </>
  );
}
```

`pageRevision` identifies the rendered data. `styleRevision` is the required
`managed-N` revision. A title edit can reuse an existing stylesheet. Pass the
full route including query, locale and all other rendering inputs such as
`variants: { market: "ca" }`. Keep authenticated and preview responses private.

Retention requires both `retain` on the adapter and an explicit public snapshot
with `cache: { identity, accessRevision }`. Use a stable content ID and rotate
the access revision whenever visibility or access changes. Omit `cache` if that
guarantee is unavailable. Each request still needs a fresh access decision.
Deleted pages, redirects and access denials take precedence over saved HTML.
Only a warm process can reuse a prior pair. A shared HTML cache can bypass this
check, so exclude these routes or arrange immediate access-aware invalidation.
[Snapshot fields and retention limits](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/PAGES.md)

## Return a real 503 for a cold page

If no pair is safe within the budget, `loadPage` throws `PagePendingError`.
A Server Component cannot set the response status after streaming starts.
For a guaranteed retry response, own the HTTP boundary in a Route Handler
or your server before streaming any HTML. This example assumes that
`renderPage` returns a `Response` with the supplied link and escaped page data.

```ts
// src/app/news/route.ts
import { PagePendingError, pageRetryResponse } from "@crosswindcss/next/delivery";
import { crosswind } from "@/lib/crosswind";
import { readPageWithRevision, renderPage } from "@/lib/content";

export async function GET(request: Request) {
  try {
    const pair = await crosswind.loadPage({
      route: "/news",
      locale: "en",
      signal: request.signal,
      load: ({ signal }) => readPageWithRevision("/news", signal),
    });
    if (!pair) return new Response(null, { status: 404 });
    return renderPage(pair.data, pair.href);
  } catch (error) {
    if (error instanceof PagePendingError) return pageRetryResponse();
    throw error;
  }
}
```

The retry page includes its own styles, `Retry-After: 5` and
`Cache-Control: private, no-store`. A build fallback is safe only at its own URL. Never
substitute it for the CSS of a newer page.

## Deploy and roll back

Keep the same mirror reachable across builds. Before switching traffic, load
the candidate, fetch its CSS with JavaScript disabled and request an old page's
original URL through the candidate. Test both release receivers during overlap.
Keep earlier release directories and every digest a page may reference throughout
the HTML cache lifetime (including stale responses), rollback period and any
longer support window for open tabs. Start that clock after the last possible
serve of the old HTML. These packages never prune the mirror. Preserve it when
moving storage or restoring a backup. Before rollback, verify the old release
against the current content and confirm that its CSS is still readable.
