# Crosswind for Storyblok

Read the published content your site renders in Storyblok and send its block names and explicit Tailwind classes to Crosswind. Run the reader in a trusted server job.

Install with `npm install @crosswindcss/storyblok`. To test a checkout, follow the [local archive instructions](https://github.com/crosswind-labs/crosswind/blob/main/docs/ADAPTERS.md#try-a-checkout).

## Configure the source and sync job

```js
import { storyblok, syncContent } from "@crosswindcss/storyblok";

const pages = storyblok({
  accessToken: process.env.STORYBLOK_DELIVERY_TOKEN,
  region: "eu",
  startsWith: "website/",
  language: "en",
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

Storyblok reads published stories and nested bloks in the chosen folder and language. The next page uses the cache version of the first. Include referenced stories from outside the folder as additional sources when those stories render components. Regions are `eu`, `us`, `ca`, `ap` and `cn`. [Storyblok stories API](https://www.storyblok.com/docs/api/content-delivery/v2/stories/retrieve-multiple-stories)

Set `classFields` to collect additional class fields. The defaults are `class`, `className`, `classNames` and `cssClasses`. Set `pageSize` between 1 and 100 to adjust the default of 100 documents per request.

Create the database's parent directory on a persistent volume. Run the job on a schedule or enqueue it after a publish, unpublish or delete. Each run reads a complete inventory so removed blocks and classes drop out of the next stylesheet. A job with its own durable queue can import `readSnapshot` from `@crosswindcss/storyblok`. [Outbox, snapshots and compiler mapping](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md)
