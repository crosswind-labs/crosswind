import assert from "node:assert/strict";
import { test } from "node:test";
import { sanity, readSnapshot } from "@crosswindcss/sanity";
import { createSelector } from "@crosswindcss/cms/selector";

const collect = (...sources) =>
  readSnapshot({ site: "site", siteId: "cms-1", sourceSequence: 7, sources });

test("Sanity uses the published query API, follows the ID cursor and selects nested blocks", async () => {
  const items = Array.from({ length: 3 }, (_, i) => ({
    _type: "page",
    _id: String(i).padStart(3, "0"),
    body: [{ _type: "hero", utility: "flex md:gap-8" }],
    title: "title-is-private",
  }));
  const cursors = [];
  const source = sanity({
    projectId: "abc",
    dataset: "main",
    types: ["page"],
    token: "read",
    classFields: ["utility"],
    pageSize: 2,
    fetch: (url, init) => {
      assert.equal(url.origin, "https://abc.api.sanity.io");
      assert.equal(url.searchParams.get("perspective"), "published");
      assert.deepEqual(JSON.parse(url.searchParams.get("$types")), ["page"]);
      assert.equal(init.headers.authorization, "Bearer read");
      const cursor = JSON.parse(url.searchParams.get("$lastId"));
      cursors.push(cursor);
      assert.match(url.searchParams.get("query"), /\[0\.\.\.2\]$/);
      return Response.json({ result: items.filter(({ _id }) => _id > cursor).slice(0, 2) });
    },
  });
  const snapshot = await collect(source);
  assert.deepEqual(cursors, ["", "001"]);
  assert.equal(snapshot.documents.length, 3);
  assert.ok(!JSON.stringify(snapshot).includes("title-is-private"));
  const select = createSelector({
    baseEntries: ["shell"],
    entries: { hero: ["button", "hero"], unused: "unused" },
  });
  assert.deepEqual(select(snapshot).entries, ["button", "hero", "shell"]);
  assert.deepEqual(select(snapshot).candidates, ["flex", "md:gap-8"]);
  assert.equal(select(snapshot).coverage.unknown.length, 0);
  items.length = 0;
  assert.deepEqual(select(await collect(source)).entries, ["shell"]);
});
