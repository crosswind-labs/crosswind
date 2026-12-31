import assert from "node:assert/strict";
import { test } from "node:test";
import { contentful, readSnapshot } from "@crosswindcss/contentful";

const collect = (...sources) =>
  readSnapshot({ site: "site", siteId: "cms-1", sourceSequence: 7, sources });

test("Contentful resolves included entries, cycles and localized class fields on every page", async () => {
  const link = (id) => ({ sys: { type: "Link", linkType: "Entry", id } });
  const entry = (id, type, fields) => ({
    sys: { id, type: "Entry", contentType: { sys: { id: type } } },
    fields,
  });
  const offsets = [];
  const source = contentful({
    space: "space",
    environment: "staging",
    types: ["page"],
    accessToken: "delivery",
    region: "eu",
    fetch: (url, init) => {
      const skip = Number(url.searchParams.get("skip"));
      offsets.push(skip);
      assert.equal(url.origin, "https://cdn.eu.contentful.com");
      assert.equal(url.pathname, "/spaces/space/environments/staging/entries");
      assert.equal(url.searchParams.get("content_type"), "page");
      assert.equal(url.searchParams.get("locale"), "*");
      assert.equal(init.headers.authorization, "Bearer delivery");
      assert.equal(init.redirect, "error");
      return Response.json({
        skip,
        total: 2,
        items: [entry(`page-${skip}`, "page", { section: link("hero") })],
        includes: {
          Entry: [entry("hero", "hero", { className: { en: "mt-4", fr: "mt-8" }, self: link("hero") })],
        },
      });
    },
  });
  const { documents } = await collect(source);
  assert.deepEqual(offsets, [0, 1]);
  assert.deepEqual(documents[1], {
    id: "page-1",
    type: "page",
    locale: "*",
    blocks: ["hero"],
    candidates: ["mt-4", "mt-8"],
  });
});
