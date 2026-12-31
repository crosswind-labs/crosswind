# Crosswind for Sanity

Read the published content your site renders in Sanity and send its block names and explicit Tailwind classes to Crosswind. Run the reader in a trusted server job.

Install with `npm install @crosswindcss/sanity`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the source and sync job

```js
import { sanity, syncContent } from "@crosswindcss/sanity";

const pages = sanity({
  projectId: "abc123",
  dataset: "production",
  types: ["page", "sharedBanner"],
  token: process.env.SANITY_READ_TOKEN,
  classFields: ["utilities"],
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

Sanity reads the published perspective from the query API and pages by document ID. Include the types of separately referenced documents in `types` when they contribute styles. Inline arrays and Portable Text objects are traversed. [Sanity query API](https://www.sanity.io/docs/http-reference/query)

Set `classFields` to collect additional class fields. The defaults are `class`, `className`, `classNames` and `cssClasses`. Set `pageSize` between 1 and 100 to adjust the default of 100 documents per request.

Create the database's parent directory on a persistent volume. Run the job on a schedule or enqueue it after a publish, unpublish or delete. Each run reads a complete inventory so removed blocks and classes drop out of the next stylesheet. A job with its own durable queue can import `readSnapshot` from `@crosswindcss/sanity`. [Outbox, snapshots and compiler mapping](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md)
