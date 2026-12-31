# Crosswind for SvelteKit

Render the published Crosswind stylesheet and receive signed publication notifications in SvelteKit. Use a Node server runtime and request-time rendering for pages that should pick up new CSS without a rebuild. Keep the read credential and signing secret in the server module.

Install with `npm install @crosswindcss/sveltekit`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the server

```ts
// src/lib/server/crosswind.ts
import { createCrosswind } from "@crosswindcss/sveltekit";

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

Return the link from the server layout and render it in the root layout.

```ts
// src/routes/api/crosswind/+server.ts
import { crosswind } from "$lib/server/crosswind";
export const POST = crosswind.POST;
```

```ts
// src/routes/+layout.server.ts
import { crosswind } from "$lib/server/crosswind";
export const load = crosswind.load;
```

```svelte
<!-- src/routes/+layout.svelte (Svelte 5) -->
<script>
  let { data, children } = $props();
</script>
<svelte:head><link {...data.crosswind} /></svelte:head>
{@render children()}
```

If you already have a layout load function, merge `await crosswind.load()` into its returned data. [SvelteKit routing](https://svelte.dev/docs/kit/routing)

For credential rotation, `readToken` also accepts a server-side callback and `previousNotificationSecret` accepts the previous signing secret.
