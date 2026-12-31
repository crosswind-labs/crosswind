# Crosswind for Payload

Read the published content your site renders in Payload and send its block names and explicit Tailwind classes to Crosswind. Run the reader in a trusted server job.

Install with `npm install @crosswindcss/payload`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the source and sync job

```js
import { payload, syncContent } from "@crosswindcss/payload";

const pages = payload({
  apiUrl: "https://cms.example.com/api",
  collections: ["pages"],
  depth: 1,
  locale: "en",
  authorization: process.env.PAYLOAD_READ_AUTHORIZATION,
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

Payload reads the collection REST API with `draft=false` and honors its access rules. Supply the complete Authorization header value if your published content requires one. `depth` defaults to 0 and controls populated relationships. Collections with drafts export published records. Add a custom source for Payload globals required by the renderer. [Payload REST API](https://payloadcms.com/docs/rest-api/overview)

Set `classFields` to collect additional class fields. The defaults are `class`, `className`, `classNames` and `cssClasses`. Set `pageSize` between 1 and 100 to adjust the default of 100 documents per request.

Create the database's parent directory on a persistent volume. Run the job on a schedule or enqueue it after a publish, unpublish or delete. Each run reads a complete inventory so removed blocks and classes drop out of the next stylesheet. A job with its own durable queue can import `readSnapshot` from `@crosswindcss/payload`. [Outbox, snapshots and compiler mapping](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md)
