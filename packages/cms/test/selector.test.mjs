import assert from "node:assert/strict";
import { test } from "node:test";
import { readSnapshot } from "@crosswindcss/cms";
import { createSelector, UnmappedBlockError } from "@crosswindcss/cms/selector";
import { classKeys, document } from "@crosswindcss/cms/source";

const options = {
  baseEntries: ["shell"],
  entries: { hero: ["hero", "button"] },
};
const page = { id: "7", type: "page", locale: "fr", blocks: ["hero"], candidates: ["lg:py-24"] };
const renamed = { ...page, blocks: ["heroFeature"] };

test("explicit legacy mode retains its shape and explicit candidates across a block rename", () => {
  const select = createSelector({ ...options, coverage: "legacy" });
  assert.deepEqual(select({ documents: [page] }), {
    entries: ["button", "hero", "shell"],
    candidates: ["lg:py-24"],
  });
  assert.deepEqual(select({ documents: [renamed] }), {
    entries: ["shell"],
    candidates: ["lg:py-24"],
  });
});

test("report mode attributes every unknown to its document without recording the body", () => {
  const select = createSelector({ ...options, coverage: "report" });
  const selection = select({
    documents: [
      { ...renamed, body: "private text" },
      { ...renamed, locale: "en", blocks: ["heroFeature", "heroFeature"] },
    ],
  });
  assert.deepEqual(selection, {
    entries: ["shell"],
    candidates: ["lg:py-24"],
    coverage: {
      mapped: [],
      ignored: [],
      unknown: ["fr", "en"].map((locale) => ({
        documentId: "7",
        documentType: "page",
        locale,
        block: "heroFeature",
      })),
    },
  });
});

test("strict selection rejects the renamed block and identifies the mapping to fix", () => {
  const select = createSelector({
    ...options,
    mappingFile: "src/catalog.cjs",
  });
  assert.throws(
    () => select({ documents: [renamed, { ...renamed, id: "8" }] }),
    (error) => {
      assert.ok(error instanceof UnmappedBlockError);
      assert.equal(error.code, "CW_UNMAPPED_BLOCK");
      for (const field of ["CW_UNMAPPED_BLOCK", "heroFeature", "7", "8", "fr", "src/catalog.cjs"])
        assert.ok(error.message.includes(field), field);
      assert.deepEqual(
        error.coverage.unknown.map((hit) => hit.documentId),
        ["7", "8"],
      );
      assert.ok(!error.message.includes("lg:py-24"));
      assert.ok(!JSON.stringify(error).includes("unknown"));
      return true;
    },
  );
});

test("strict selection keeps nested blocks under ignored wrappers and skips document metadata", async () => {
  const content = {
    _type: "page",
    body: [{ _type: "wrapper", className: "p-4", children: [{ _type: "hero", className: "grid" }] }],
    seo: { _type: "seo" },
  };
  const snapshot = await readSnapshot({
    site: "demo",
    siteId: 1,
    sourceSequence: 1,
    sources: [
      () => [
        document(
          { id: 7, type: "page", content },
          {
            fields: classKeys(),
            blockType: (node) => node._type,
          },
        ),
      ],
    ],
  });
  const select = createSelector({ ...options, coverage: "strict", ignore: ["wrapper", "seo"] });
  const location = { documentId: "7", documentType: "page" };
  assert.deepEqual(select(snapshot), {
    entries: ["button", "hero", "shell"],
    candidates: ["grid", "p-4"],
    coverage: {
      mapped: [{ ...location, block: "hero", entries: ["hero", "button"] }],
      ignored: [
        { ...location, block: "seo" },
        { ...location, block: "wrapper" },
      ],
      unknown: [],
    },
  });
});

test("document types can select layouts and duplicate block names only contribute once", () => {
  const select = createSelector({ entries: { page: "layout", hero: "hero" }, coverage: "strict" });
  const result = select({ documents: [{ ...page, blocks: ["page", "hero", "hero"] }] });
  assert.deepEqual(result.entries, ["hero", "layout"]);
  assert.deepEqual(
    result.coverage.mapped.map((hit) => hit.block),
    ["page", "hero"],
  );
});

test("invalid coverage options fail before publication and empty assignments cannot mask missing entries", () => {
  for (const extra of [
    { coverage: "strcit" },
    { baseEntries: "shell" },
    { ignore: "hero" },
    { ignore: ["hero"] },
    { ignore: [""] },
    { mappingFile: " " },
  ])
    assert.throws(() => createSelector({ ...options, coverage: "strict", ...extra }), TypeError);
  const select = createSelector({ entries: { hero: [] }, coverage: "strict" });
  assert.throws(() => select({ documents: [page] }), { code: "CW_UNMAPPED_BLOCK" });
  assert.throws(
    () => select({ documents: [{ ...page, blocks: [{ blockName: "hero" }] }] }),
    /block names/,
  );
});
