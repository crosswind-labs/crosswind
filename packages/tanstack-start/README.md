# Crosswind for TanStack Start

Use `@crosswindcss/tanstack-start` on a Node host to load a verified stylesheet into the document head and receive signed publication notifications. Configure the credentials in a server-only module. The router receives a serializable list of stylesheet links.

```ts
// src/lib/crosswind.server.ts
import { createCrosswind } from "@crosswindcss/tanstack-start";

export const crosswind = createCrosswind({
  apiUrl: process.env.CROSSWIND_API_URL!,
  scope: { org: "agency", site: "website", environment: "production" },
  release: process.env.CROSSWIND_RELEASE!,
  assetOrigin: process.env.CROSSWIND_ASSET_ORIGIN!,
  readToken: process.env.CROSSWIND_READ_TOKEN!,
  notificationSecret: process.env.CROSSWIND_NOTIFICATION_SECRET!,
});
```

For [self-hosted delivery](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/README.md#choose-a-receiver),
replace `apiUrl`, `readToken` and `notificationSecret` with
`transport: "host" as const`, `catalogUrl` and `catalogToken`.
Register the same receiver route on the worker. Keep the token on the server.

```ts
// src/lib/stylesheet.ts
import { createServerFn } from "@tanstack/react-start";
import { crosswind } from "./crosswind.server";

export const getStylesheet = createServerFn({ method: "GET" }).handler(() => crosswind.loadHead());
```

```tsx
// src/routes/__root.tsx
import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { getStylesheet } from "../lib/stylesheet";

export const Route = createRootRoute({
  loader: () => getStylesheet(),
  head: ({ loaderData }) => ({ links: loaderData?.links }),
  shellComponent: ({ children }) => (
    <html><head><HeadContent /></head><body>{children}<Scripts /></body></html>
  ),
});
```

```ts
// src/routes/api.crosswind.ts
import { createFileRoute } from "@tanstack/react-router";
import { crosswind } from "../lib/crosswind.server";

export const Route = createFileRoute("/api/crosswind")({
  server: { handlers: { POST: crosswind.POST } },
});
```

Configure the receiver URL and signing secret for the same Crosswind environment. Sites with cached HTML can pass `revalidate(manifest)` to purge or regenerate the affected documents. Crosswind verifies the notification and retrieves the current scoped manifest before invoking the callback. DVA consumers that already receive a revision-pinned CSS URL can render that URL directly. [Adapter installation](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout) · [TanStack Start server functions](https://tanstack.com/start/latest/docs/framework/react/guide/server-functions)
