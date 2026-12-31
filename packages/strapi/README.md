# Crosswind for Strapi

Read the published content your site renders in Strapi and send its block names and explicit Tailwind classes to Crosswind. Run the reader in a trusted server job.

Install with `npm install @crosswindcss/strapi`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the source and sync job

```js
import { strapi, syncContent } from "@crosswindcss/strapi";

const pages = strapi({
  apiUrl: "https://cms.example.com/api",
  collections: ["pages"],
  token: process.env.STRAPI_READ_TOKEN,
  locale: "en",
  populate: { "populate[sections][on][layout.hero][populate]": "*" },
});

const result = await syncContent({
  sources: [pages],
  siteId: "website-production-cms",
  database: "/var/lib/crosswind/website.sqlite",
  apiUrl: process.env.CROSSWIND_API_URL,
  scope: { org: "agency", site: "website", environment: "production" },
  contentToken: process.env.CROSSWIND_CONTENT_TOKEN,
});
console.log(result.status, result.sequence);
```

Use Strapi 5 plural REST API IDs. The default `populate: "*"` loads one level. Pass the population parameters for the same nested components, relations and dynamic zones that the frontend renders. A second source can supply another locale or collection with a different population query. [Strapi population](https://docs.strapi.io/cms/api/rest/populate-select)

Set `classFields` to collect additional class fields. The defaults are `class`, `className`, `classNames` and `cssClasses`. Set `pageSize` between 1 and 100 to adjust the default of 100 documents per request.

Create the database's parent directory on a persistent volume. Run the job on a schedule or enqueue it after a publish, unpublish or delete. Each run reads a complete inventory so removed blocks and classes drop out of the next stylesheet. A job with its own durable queue can import `readSnapshot` from `@crosswindcss/strapi`. [Outbox, snapshots and compiler mapping](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md)
