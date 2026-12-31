# Crosswind for Astro

Render the published Crosswind stylesheet and receive signed publication notifications in Astro. Use a Node server runtime and request-time rendering for pages that should pick up new CSS without a rebuild. Keep the read credential and signing secret in the server module.

Install with `npm install @crosswindcss/astro`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the server

```ts
// src/lib/crosswind.ts
import { createCrosswind } from "@crosswindcss/astro";

const options = {
  apiUrl: process.env.CROSSWIND_API_URL!,
  scope: { org: "agency", site: "website", environment: "production" },
  release: process.env.CROSSWIND_RELEASE!,
  assetOrigin: process.env.CROSSWIND_ASSET_ORIGIN!,
  readToken: process.env.CROSSWIND_READ_TOKEN!,
  notificationSecret: process.env.CROSSWIND_NOTIFICATION_SECRET!,
};
export const crosswind = createCrosswind(options);
```

For [self-hosted delivery](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/README.md#choose-a-receiver),
replace `apiUrl`, `readToken` and `notificationSecret` with
`transport: "host" as const`, `catalogUrl` and `catalogToken`.
Register the same receiver route on the worker. Keep the token on the server.

For Cloud, deploy the receiver and set its URL and signing secret on the matching environment. Run `crosswind doctor --check receiver`, then connect the layout after the first successful publication. If your app caches HTML, pass a `revalidate` callback that purges the affected pages. For prerendered pages, trigger regeneration. The receiver rereads the current manifest before calling your callback.

## Connect the routes and layout

Use a Node server adapter and on-demand rendering for pages that use this layout.

```ts
// src/pages/api/crosswind.ts
import { crosswind } from "../../lib/crosswind";
export const prerender = false;
export const POST = crosswind.POST;
```

```astro
---
// src/layouts/Base.astro
import Stylesheet from "@crosswindcss/astro/Stylesheet.astro";
import { crosswind } from "../lib/crosswind";
---
<html><head><Stylesheet {crosswind} /></head><body><slot /></body></html>
```

The component renders a normal link in the initial HTML. [Astro server endpoints](https://docs.astro.build/en/guides/endpoints/)

For credential rotation, `readToken` also accepts a server-side callback and `previousNotificationSecret` accepts the previous signing secret.
