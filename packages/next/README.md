# @crosswindcss/next

This package links a published Crosswind stylesheet in Next.js.
`CrosswindStyles` renders the stylesheet link.
The link precedence is `crosswind`.
Pass `live` in development to poll for a new stylesheet hash.
Import `CrosswindStyles` from `@crosswindcss/next`. If you mount the development
poller directly, import `LiveStyles` from `@crosswindcss/next/live`.

For a local setup, `crosswindMode` reads `CROSSWIND_ENABLED` and `CROSSWIND_MODE`.
Set `CROSSWIND_ENABLED` to `1` to enable Crosswind. Otherwise the mode is `off`.
Choose `source` or `catalog` with `CROSSWIND_MODE`.
When the mode is omitted, production uses `catalog` and development uses `source`.

```js
import crosswindMode from "@crosswindcss/next/mode";

const mode = crosswindMode(process.env);
```

If an existing project uses prefixed variables, pass its prefix explicitly during
migration. For example, `crosswindMode(process.env, "shop")` also reads
`SHOP_CROSSWIND_ENABLED` and `SHOP_CROSSWIND_MODE`. Unprefixed values take priority.

Catalog mode needs `CROSSWIND_RELEASE` and `CROSSWIND_TOKEN` at runtime.
The release id can come from the build. Do not put the CSS URL in the build.
The page reads the manifest and then uses `cssUrl`.

The adapter uses the Next.js 16 and React 19 APIs. Field Notes and the
production consumer tests use Next.js 16.4.6. Use a patched release for
deployment. The peer range describes API compatibility.

Apache-2.0. See [LICENSE](LICENSE).

## Managed service (App Router)

This setup links the latest stylesheet. The page and CSS can update at different
times. For WordPress pages that need to update together, use
[coordinated delivery](https://github.com/crosswind-labs/crosswind/blob/main/packages/next/DELIVERY.md). Choose one approach per page.

Install `@crosswindcss/next` in the application. The global CLI is a separate tool;
it is not required as an application dependency. Register the adapter yourself:

The adapter works with supported Next.js deployments on any hosting provider or
your own infrastructure. Vercel's workload identity is an optional integration;
a scoped read token or a server-side token provider works independently of it.

```ts
// src/lib/crosswind.ts
import "server-only";
import { createCrosswind } from "@crosswindcss/next/cloud";
export const crosswind = createCrosswind({
  apiUrl: process.env.CROSSWIND_API_URL!,
  scope: { org: "agency", site: "example", environment: "staging" },
  readToken: process.env.CROSSWIND_READ_TOKEN!,
  notificationSecret: process.env.CROSSWIND_NOTIFICATION_SECRET!,
  release: process.env.CROSSWIND_RELEASE!,
  assetOrigin: process.env.CROSSWIND_ASSET_ORIGIN!,
});
```

For [self-hosted delivery](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/README.md#choose-a-receiver),
replace `apiUrl`, `readToken` and `notificationSecret` with
`transport: "host" as const`, `catalogUrl` and `catalogToken`.
Register the same receiver route on the worker. Keep the token on the server.

```ts
// src/app/api/crosswind/route.ts
import { crosswind } from "@/lib/crosswind";
export const POST = crosswind.POST;
```

Use the same server module in the root layout. Adjust the import alias to match your project.

```tsx
// src/app/layout.tsx
import type { ReactNode } from "react";
import { CrosswindStyles } from "@crosswindcss/next";
import { crosswind } from "@/lib/crosswind";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const manifest = await crosswind.readManifest();
  return (
    <html>
      <head><CrosswindStyles manifest={manifest} /></head>
      <body>{children}</body>
    </html>
  );
}
```

Set the same release ID used by the compiler artifact in this frontend's
build. `assetOrigin` is the origin of your public CSS URL, not the API origin.
Use the public CSS origin supplied by Crosswind Cloud. Deploy the server module
and POST route first, then run the receiver check. Add the layout integration only
after the first CSS publication; an unpublished manifest cannot be read during a
Next.js build.

Save the website URL, this route's full URL, and the same signing secret in the
cloud settings. Deploy the route, then run `crosswind doctor --check receiver`.
This diagnostic does not need an existing manifest and does not clear caches.

The adapter caches render-time manifest reads with a scoped tag and five-minute
fallback. Signed notifications trigger an authoritative `cache: no-store` read,
expire that tag, and call `revalidatePath('/', 'layout')` after real publications.
Next.js revalidates when a matching path is next requested. Set explicit `paths`
with `{path, type: 'page' | 'layout'}` to narrow that invalidation. It does not force
an already open browser to reload. Source-mode `LiveStyles` remains a separate
local development feature.

Keep this adapter in server-only modules. Do not expose read/signing credentials
through `NEXT_PUBLIC_` settings. Protected previews remain protected; automated
HTML checks can require a manual browser check in that case.

When your managed service supports non-expiring scoped credentials, a read token
can remain valid until revoked on any host without a renewal job. Store it as a
server-side secret and revoke it if exposed or retired. Existing expiring tokens
must be replaced and the consuming deployment updated once.

`readToken` may also be an async server-side function that returns the current
credential. Crosswind calls it for each API request, allowing an external identity
or secret provider to update the credential without rebuilding the application.
The provider must handle renewal, secure storage, errors, and monitoring; this
adapter does not rotate tokens by itself.

For example, a host that updates a mounted secret file can supply a provider
without tying the adapter to a particular platform:

```ts
import { readFile } from "node:fs/promises";

// Set readToken in createCrosswind's server-only configuration:
const readToken = async () =>
  (await readFile("/run/secrets/crosswind-read-token", "utf8")).trim();
```

Arrange for the host's secret manager to update the file securely. A token
provider alone does not issue new tokens or extend their expiration.

For a managed service that supports Vercel workload identities, an administrator
can bind the exact Vercel project and environment with `crosswind identity vercel`.
Enable OIDC in Vercel, install `@vercel/oidc` 3.7.0 or newer, and pass its server-only
`() => getVercelOidcToken({ audience: "https://crosswindcss.com" })` as
`readToken`. Vercel renews the short-lived
identity without changing the frontend's environment variables. Verify the
connection before revoking any existing read token. This does not rotate the
separate notification signing secret.

For a zero-downtime signing-secret rotation, deploy the adapter with the new
`notificationSecret` and the old `previousNotificationSecret`. Update the Cloud
environment's signing secret, verify delivery, and then remove the old value.
Both values stay server-side. During release overlap, give each deployment its
own receiver URL when activating that release; both use the environment secret.
