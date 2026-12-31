import assert from "node:assert/strict";
import { test } from "node:test";
import { strapi, readSnapshot } from "@crosswindcss/strapi";

const collect = (...sources) =>
  readSnapshot({ site: "site", siteId: "cms-1", sourceSequence: 7, sources });

test("Strapi requests populated published dynamic zones, locales and all collection pages", async () => {
  const pages = [];
  const source = strapi({
    apiUrl: "https://cms.example/sub/api/",
    collections: ["pages"],
    locale: "fr",
    populate: { "populate[sections][on][layout.hero][populate]": "*" },
    fetch: (url) => {
      const page = Number(url.searchParams.get("pagination[page]"));
      pages.push(page);
      assert.equal(url.pathname, "/sub/api/pages");
      assert.equal(url.searchParams.get("populate[sections][on][layout.hero][populate]"), "*");
      assert.equal(url.searchParams.get("status"), "published");
      assert.equal(url.searchParams.get("locale"), "fr");
      return Response.json({
        data: [{ documentId: `id-${page}`, sections: [{ __component: "layout.hero", class: "p-4" }] }],
        meta: { pagination: { page, pageSize: 1, total: 2 } },
      });
    },
  });
  const { documents } = await collect(source);
  assert.deepEqual(pages, [1, 2]);
  assert.deepEqual(documents[0], {
    id: "id-1",
    type: "pages",
    locale: "fr",
    blocks: ["layout.hero"],
    candidates: ["p-4"],
  });
});
