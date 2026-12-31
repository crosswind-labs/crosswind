import assert from "node:assert/strict";
import test from "node:test";
import { createSelector } from "@crosswindcss/cms/selector";
import { inventoryFromWordPress } from "@crosswindcss/cms/wordpress";

const reference = { blockName: "core/block", attrs: { ref: 8 }, innerBlocks: [] };
const post = {
  id: 1,
  type: "page",
  blocks: [
    { blockName: null, attrs: [], innerHTML: "Private prose" },
    {
      blockName: "core/group",
      attrs: { className: "p-8   flex" },
      innerBlocks: [
        { blockName: "core/paragraph", attrs: { className: "p-8" }, innerHTML: "More prose" },
        reference,
        reference,
      ],
    },
  ],
};
const raw = {
  version: 1,
  siteId: 7,
  site: "example",
  contentRevision: "managed-2",
  sourceSequence: 2,
  publishing: true,
  documents: [post],
  uploads: { path: "uploads", url: "https://private.example/uploads" },
};
const reusableBlocks = {
  8: [{ blockName: "acf/hero", attrs: { className: "md:p-10", title: "Internal title" } }],
};

test("stock WordPress blocks, nesting and synced patterns feed the CMS selector", () => {
  const inventory = inventoryFromWordPress(raw, { reusableBlocks });
  assert.deepEqual(inventory, {
    version: 1,
    siteId: 7,
    site: "example",
    contentRevision: "managed-2",
    sourceSequence: 2,
    publishing: true,
    documents: [
      {
        id: "1",
        type: "page",
        blocks: ["acf/hero", "core/group", "core/paragraph"],
        candidates: ["flex", "md:p-10", "p-8"],
      },
    ],
  });
  const select = createSelector({ ignore: ["core/paragraph"], entries: { "acf/hero": "Hero", "core/group": "Group" } });
  assert.deepEqual(select(inventory).entries, ["Group", "Hero"]);
});

test("legacy catalogs require an explicit sequence and retain the publishing flag", () => {
  const legacy = { ...raw, publishing: false, documents: [] };
  delete legacy.sourceSequence;
  assert.throws(() => inventoryFromWordPress(legacy), /sourceSequence/);
  const normalized = inventoryFromWordPress(legacy, { sourceSequence: 22 });
  assert.equal(normalized.sourceSequence, 22);
  assert.equal(normalized.contentRevision, raw.contentRevision);
  assert.equal(normalized.publishing, false);
  assert.throws(() => inventoryFromWordPress(raw, { sourceSequence: 3 }), /conflicts/);
});

test("unresolved or cyclic references and incompatible custom parsers fail explicitly", () => {
  assert.throws(() => inventoryFromWordPress(raw), /post 1.*unresolved reusable block 8/);
  assert.throws(() => inventoryFromWordPress(raw, { reusableBlocks: { 8: [reference] } }), /cycle/);
  for (const block of [
    { name: "acf/hero" },
    "acf/hero",
    { blockName: "core/block", attrs: {} },
    { blockName: "core/group", innerBlocks: {} },
    { blockName: "core/group", attrs: { className: 1 } },
  ]) {
    assert.throws(
      () =>
        inventoryFromWordPress({
          ...raw,
          documents: [{ ...post, blocks: [block] }],
        }),
      /WordPress post 1/,
    );
  }
});
