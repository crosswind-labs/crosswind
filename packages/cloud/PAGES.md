# Serve a page with its stylesheet

Use `createPageLoader` in a Node server with a release-scoped
[WordPress delivery reader](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/FALLBACK.md). Create one loader per deployment.
Mount the matching asset handler at `/crosswind-assets/<release>/<hash>.css`
on the application origin. Keep each immutable CSS file available for at
least the longest HTML cache lifetime and rollback window.

```ts
import {
  createPageLoader, PagePendingError, pageRetryResponse,
} from "@crosswindcss/cloud/delivery";

const loadPage = createPageLoader({
  delivery,
  waitMs: 1000,
  pollMs: 50,
  retain: { maxAgeMs: 60_000, maxEntries: 64, maxBytes: 4 * 1024 * 1024 },
});

export async function render(request: Request, locale: string) {
  const url = new URL(request.url);
  try {
    const page = await loadPage({
      route: url.pathname + url.search,
      locale,
      variants: { layout: "standard" },
      signal: request.signal,
      async load({ signal }) {
        const post = await readPublicPage(url, locale, { signal });
        if (!post) return null;
        return {
          data: post.view,
          pageRevision: post.revision,
          styleRevision: post.requiredStyleRevision,
          visibility: "public",
          cache: { identity: post.id, accessRevision: post.accessRevision },
        };
      },
    });
    if (page === null) return new Response(null, { status: 404 });
    return renderHtml(page.data, page.href);
  } catch (error) {
    if (error instanceof PagePendingError) return pageRetryResponse();
    throw error;
  }
}
```

`readPublicPage` and `renderHtml` belong to the application. The WordPress
[`pageSnapshot` helper](https://github.com/crosswind-labs/crosswind/blob/main/packages/wordpress/DELIVERY.md#serve-the-matching-page)
can attach the style revision to your page endpoint. Read the page,
its current visibility and both revision strings together on **every request**.
Use a consistent CMS snapshot. Return `null` for missing pages, or return
`{ notFound: true }` or `{ redirect: { destination: "/login" } }` when your
framework expects those results. Thrown redirects and errors pass through.
Apply access checks before returning any data, including private responses.

`pageRevision` identifies the rendered content. A title edit changes it.
`styleRevision` is the managed style revision that content requires, such as
`managed-31`. A title edit can keep the same style revision. Delivery reads
before and after the page must agree on that revision. The loader can wait
for a delayed publication within the total request budget. Forward the signal
to stop work when the client leaves or the budget runs out.

Render `page.href` once in the initial HTML. The returned `page.manifest.cssUrl`
also points to this same-origin path for use with `CrosswindStyles`. Use the
original delivery manifest for publication operations.

## One request for a public WordPress page

If the WordPress plugin registers a
[`publicPage` callback](https://github.com/crosswind-labs/crosswind/blob/main/packages/wordpress/DELIVERY.md#read-a-public-page-in-one-request),
add `wordpress: true` to the request above. The server sends the route,
locale and variants to WordPress. WordPress checks visibility and the
source sequence and returns both the page and the verified delivery state.
A current page needs one request. A cold page can still poll for pending CSS.

Keep `load` for older WordPress versions. The loader uses it only if the
transport lacks support or WordPress reports that the route is unavailable.
Both paths must enforce the same access rules and return the same page shape.
Missing and restricted pages return `null`. If the revision changes during
the read or the response fails validation, the loader throws
`PagePendingError`. Neither case authorizes a retained page.

## When a previous pair is safe

Retention requires both `retain` on the loader and `cache` on a public page.
Use a stable string identity across aliases, rotate `accessRevision` on every
access change, and include every rendering dimension in the URL, locale or
string variants. Omit `cache` for personalized responses, previews and
anything you cannot safely share with every visitor to that variant. For
authorized private views, return `visibility: "private"` or `"restricted"`.
These require a fresh pair.

The loader stores a bounded in-memory copy of each eligible pair. Use plain
serializable data. An oversized or uncopyable pair can still render fresh.
Older entries leave first under memory pressure. A process restart or another
server may have no copy. `retained` and `ageMs` describe the actual response.
A failed page read never authorizes reuse.

If the loader cannot confirm a match or reuse a safe copy, it throws
`PagePendingError`. The retry helper returns a self-contained HTTP 503 with
`Retry-After` and `Cache-Control: private, no-store`. Ensure proxies and
framework caches also respect access changes. A request served entirely from
an HTML cache bypasses the page loader.
