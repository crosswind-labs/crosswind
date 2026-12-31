# Crosswind for React Router

Render the published Crosswind stylesheet and receive signed publication notifications in React Router. Use a Node server runtime and request-time rendering for pages that should pick up new CSS without a rebuild. Keep the read credential and signing secret in the server module.

Install with `npm install @crosswindcss/react-router`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the server

```ts
// app/crosswind.server.ts
import { createCrosswind } from "@crosswindcss/react-router";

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

Register the resource route with `route("api/crosswind", "routes/api.crosswind.ts")` in `app/routes.ts`.

```ts
// app/routes/api.crosswind.ts
import { crosswind } from "../crosswind.server";
export const action = crosswind.action;
```

```tsx
// app/root.tsx
import { Links, Meta, Outlet, Scripts, useLoaderData } from "react-router";
import { crosswind } from "./crosswind.server";
export const loader = crosswind.loader;

export default function App() {
  const { crosswind: stylesheet } = useLoaderData<typeof loader>();
  return (
    <html>
      <head>
        <Meta />
        <Links />
        <link {...stylesheet} />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
```

An existing root loader can merge `await crosswind.loader()` into its return value. [React Router resource routes](https://reactrouter.com/how-to/resource-routes)

For credential rotation, `readToken` also accepts a server-side callback and `previousNotificationSecret` accepts the previous signing secret.
