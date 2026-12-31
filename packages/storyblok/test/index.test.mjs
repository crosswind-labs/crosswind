import assert from "node:assert/strict";
import { test } from "node:test";
import { storyblok, readSnapshot } from "@crosswindcss/storyblok";

const collect = (...sources) =>
  readSnapshot({ site: "site", siteId: "cms-1", sourceSequence: 7, sources });

test("Storyblok pins the published cache version for subsequent pages of the chosen folder and language", async () => {
  const pages = [];
  const { documents } = await collect(
    storyblok({
      accessToken: "delivery",
      region: "ca",
      startsWith: "site/",
      language: "fr",
      fetch: (url) => {
        const page = Number(url.searchParams.get("page"));
        const cv = url.searchParams.get("cv");
        pages.push({ page, cv });
        assert.equal(url.origin, "https://api-ca.storyblok.com");
        assert.equal(url.searchParams.get("version"), "published");
        assert.equal(url.searchParams.get("starts_with"), "site/");
        assert.equal(url.searchParams.get("language"), "fr");
        const story = {
          uuid: `story-${page}`,
          content: { component: "page", body: [{ component: "banner", class: "p-2" }] },
        };
        return Response.json({ cv: 123, stories: [story] }, { headers: { total: "2" } });
      },
    }),
  );
  assert.deepEqual(pages, [
    { page: 1, cv: null },
    { page: 2, cv: "123" },
  ]);
  assert.deepEqual(documents[1].blocks, ["banner", "page"]);
});
