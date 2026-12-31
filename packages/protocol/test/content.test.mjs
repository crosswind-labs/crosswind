import assert from "node:assert/strict";
import test from "node:test";
import {
  parseCatalog,
  parseContentEvent,
  parseInventory,
  parseSelection,
  parseSnapshot,
} from "@crosswindcss/protocol";

const catalog = {
  schema_version: 1,
  entries: {
    shell: { candidates: ["flex"] },
    hero: { candidates: ["p-[37px]"] },
  },
};

test("compact catalogs work without private traces, full catalogs preserve them", () => {
  const compact = {
    ...catalog,
    fingerprint: "a".repeat(64),
    capabilities: ["tsx"],
  };
  assert.equal(parseCatalog(compact), compact);
  const full = {
    ...compact,
    generator: "tailpack",
    entries: {
      hero: {
        ...catalog.entries.hero,
        sources: ["Hero.tsx"],
        assets: [],
        external: [],
        diagnostics: [
          { code: "dynamic", file: "Hero.tsx", message: "Dynamic class." },
        ],
      },
    },
    sources: { "Hero.tsx": "b".repeat(64) },
  };
  assert.equal(parseCatalog(full), full);
  for (const change of [
    { schema_version: undefined },
    { schema_version: 2 },
    { fingerprint: "broken" },
    { sources: { "Hero.tsx": true } },
    { entries: [] },
    { entries: { hero: { candidates: ["a b"] } } },
    { capabilities: "tsx" },
  ])
    assert.throws(() => parseCatalog({ ...full, ...change }), /catalog/);
});

const doc = {
  id: "page-1",
  type: "page",
  blocks: ["hero"],
  candidates: ["mt-6"],
};
const inventory = {
  version: 1,
  site: "demo",
  siteId: "cms-1",
  sourceSequence: 2,
  publishing: false,
  contentRevision: "styles-2",
  pageRevision: "page-7",
  documents: [doc],
};

test("variant names belong to blocks present on that document", () => {
  const parse = (variants) =>
    parseInventory({ ...inventory, documents: [{ ...doc, variants }] });
  const variants = { hero: ["split", "dark+featured"] };
  assert.equal(parse(variants).documents[0].variants, variants);
  assert.throws(() => parse({ hero: "split" }), /variants/);
  assert.throws(() => parse({ faq: ["split"] }), /unknown block/);
});

test("inventory preserves both revisions and allows one document per type, id and locale", () => {
  const localized = {
    ...inventory,
    documents: [doc, { ...doc, locale: "fr" }],
  };
  assert.equal(parseInventory(localized), localized);
  assert.throws(
    () => parseInventory({ ...inventory, documents: [doc, doc] }),
    /duplicate/,
  );
  for (const change of [
    { sourceSequence: undefined },
    { sourceSequence: 0 },
    { sourceSequence: 1.5 },
    { site: "../demo" },
    { contentRevision: "" },
    { siteId: 0 },
    { siteId: "" },
    { publishing: 1 },
    { pageRevision: 1 },
    { documents: null },
    { documents: [{ ...doc, blocks: [{}] }] },
    { documents: [{ ...doc, candidates: ["a b"] }] },
  ])
    assert.throws(
      () => parseInventory({ ...inventory, ...change }),
      /inventory/,
    );
});

test("a custom snapshot with WordPress block objects never passes for normalized content", () => {
  const custom = {
    ...inventory,
    documents: [
      { id: 12, type: "page", blocks: [{ blockName: "acf/hero", attrs: {} }] },
    ],
  };
  assert.equal(parseSnapshot(custom), custom);
  assert.throws(() => parseInventory(custom), /documents\[0\]/);
  const legacy = { ...custom };
  delete legacy.sourceSequence;
  assert.equal(parseSnapshot(legacy), legacy);
  assert.throws(
    () => parseSnapshot({ ...legacy, publishing: "true" }),
    /publishing/,
  );
  const event = { version: 1, siteId: 1, event: "content-changed" };
  assert.equal(parseContentEvent(event), event);
  assert.throws(() => parseSnapshot(event));
  assert.throws(
    () => parseContentEvent({ ...event, event: "publish" }),
    /event/,
  );
});

test("selection checks explicit candidates, coverage, diagnostics and every named entry", () => {
  const reference = {
    documentId: doc.id,
    documentType: doc.type,
    block: "hero",
  };
  const selection = {
    entries: ["shell", "hero"],
    candidates: ["p-[37px]"],
    handled: ["hero"],
    ignored: ["metadata"],
    coverage: {
      mapped: [{ ...reference, entries: ["hero"] }],
      ignored: [{ ...reference, block: "metadata" }],
      unknown: [{ ...reference, block: "banner", documentId: null }],
    },
    diagnostics: [{ code: "MISSING", message: "Map banner." }],
  };
  assert.equal(parseSelection(selection, catalog), selection);
  assert.deepEqual(parseSelection({ entries: [] }, catalog), { entries: [] });
  for (const entry of ["missing", "constructor", "__proto__"])
    assert.throws(
      () => parseSelection({ ...selection, entries: [entry] }, catalog),
      /unknown catalog entry/,
    );
  assert.throws(
    () =>
      parseSelection(
        {
          ...selection,
          coverage: {
            ...selection.coverage,
            mapped: [{ ...reference, entries: ["missing"] }],
          },
        },
        catalog,
      ),
    /coverage.mapped/,
  );
  for (const change of [
    { entries: undefined },
    { entries: "shell" },
    { candidates: [false] },
    { candidates: ["a b"] },
    { handled: [""] },
    { ignored: "metadata" },
    { coverage: {} },
    { diagnostics: [null] },
  ])
    assert.throws(
      () => parseSelection({ ...selection, ...change }, catalog),
      /selection/,
    );
});
