# Crosswind for Nuxt

Render the published Crosswind stylesheet and receive signed publication notifications in Nuxt. Use a Node server runtime and request-time rendering for pages that should pick up new CSS without a rebuild. Keep the read credential and signing secret in the server module.

Install with `npm install @crosswindcss/nuxt h3@^1.15.4`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the server

```ts
// server/utils/crosswind.ts
import { createCrosswind } from "@crosswindcss/nuxt";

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

Use these routes with Nuxt 3 or 4 on Nitro 2 and H3 1.x.

```ts
// server/api/crosswind.post.ts
import { crosswind } from "../utils/crosswind";
export default crosswind.notification;
```

```ts
// server/api/crosswind.get.ts
import { crosswind } from "../utils/crosswind";
export default crosswind.head;
```

```vue
<!-- app/app.vue (app.vue in Nuxt 3) -->
<script setup lang="ts">
const { data, error } = await useFetch("/api/crosswind");
if (error.value) throw createError(error.value);
useHead(() => ({ link: data.value?.link ?? [] }));
</script>
<template>
  <NuxtLayout><NuxtPage /></NuxtLayout>
</template>
```

The GET route serves public link attributes. The POST route passes the original request to Crosswind's signed receiver. [Nuxt server routes](https://nuxt.com/docs/4.x/directory-structure/server)

For credential rotation, `readToken` also accepts a server-side callback and `previousNotificationSecret` accepts the previous signing secret.
