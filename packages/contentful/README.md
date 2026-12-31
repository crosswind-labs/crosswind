# Crosswind for Contentful

Read the published content your site renders in Contentful and send its block names and explicit Tailwind classes to Crosswind. Run the reader in a trusted server job.

Install with `npm install @crosswindcss/contentful`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the source and sync job

```js
import { contentful, syncContent } from "@crosswindcss/contentful";

const pages = contentful({
  space: "abc123",
  environment: "master",
  accessToken: process.env.CONTENTFUL_DELIVERY_TOKEN,
  types: ["landingPage"],
  include: 3,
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

Contentful uses the Content Delivery API. It follows published entry links returned with each page, including Rich Text entry links. `include` defaults to 2 and accepts 0 through 10. Select root types, set `region: "eu"` for EU data residency, and set `locale` to narrow the default of all locales. For cross-space references or links beyond the selected depth, add a source for the referenced content. [Contentful linked entries](https://www.contentful.com/developers/docs/references/content-delivery-api/links/)

Set `classFields` to collect additional class fields. The defaults are `class`, `className`, `classNames` and `cssClasses`. Set `pageSize` between 1 and 100 to adjust the default of 100 documents per request.

Create the database's parent directory on a persistent volume. Run the job on a schedule or enqueue it after a publish, unpublish or delete. Each run reads a complete inventory so removed blocks and classes drop out of the next stylesheet. A job with its own durable queue can import `readSnapshot` from `@crosswindcss/contentful`. [Outbox, snapshots and compiler mapping](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md)
