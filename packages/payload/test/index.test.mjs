import assert from "node:assert/strict";
import { test } from "node:test";
import { payload, readSnapshot } from "@crosswindcss/payload";

const collect = (...sources) =>
  readSnapshot({ site: "site", siteId: "cms-1", sourceSequence: 7, sources });

test("Payload counts draft records for pagination and excludes their classes, including populated drafts", async () => {
  const docs = [
    { id: 3, _status: "draft", className: "hidden" },
    {
      id: 2,
      _status: "published",
      body: [{ blockType: "hero", className: ["grid"] }],
      related: { _status: "draft", className: "hidden" },
    },
    { id: 1, cssClasses: "py-4" },
  ];
  const { documents } = await collect(
    payload({
      apiUrl: "https://cms.example/api",
      collections: ["pages"],
      authorization: "users API-Key key",
      depth: 1,
      fetch: (url, init) => {
        const page = Number(url.searchParams.get("page"));
        assert.equal(url.searchParams.get("draft"), "false");
        assert.equal(url.searchParams.get("depth"), "1");
        assert.equal(init.headers.authorization, "users API-Key key");
        return Response.json({ totalDocs: docs.length, page, docs: docs.slice(page - 1, page) });
      },
    }),
  );
  assert.deepEqual(documents, [
    { id: "1", type: "pages", blocks: [], candidates: ["py-4"] },
    { id: "2", type: "pages", blocks: ["hero"], candidates: ["grid"] },
  ]);
});

test("a failed or inconsistent later page rejects the complete inventory", async () => {
  const first = { totalDocs: 2, page: 1, docs: [{ id: "a" }] };
  for (const [response, error] of [
    [() => new Response(null, { status: 429 }), /HTTP 429/],
    [() => Response.json({ docs: [], totalDocs: 2, page: 2 }), /Incomplete/],
    [() => Response.json({ docs: [], totalDocs: 1, page: 2 }), /changing/],
    [() => Response.json({ ...first, page: 2 }), /Duplicate/],
  ]) {
    const source = payload({
      apiUrl: "https://cms.example/api",
      collections: ["pages"],
      fetch: (url) => (url.searchParams.get("page") === "1" ? Response.json(first) : response()),
    });
    await assert.rejects(collect(source), error);
  }
});

test("rejects an invalid collection path", () => {
  assert.throws(() => payload({ collections: ["../drafts"], apiUrl: "https://cms.example" }), /segment/);
});
