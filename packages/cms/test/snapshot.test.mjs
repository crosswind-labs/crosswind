import assert from "node:assert/strict";
import { test } from "node:test";
import { readSnapshot } from "@crosswindcss/cms";

const collect = (...sources) =>
  readSnapshot({ site: "site", siteId: "cms-1", sourceSequence: 7, sources });

test("snapshots have deterministic bytes across source order and bound serialized UTF-8 size", async () => {
  const a = () => [{ type: "page", id: "a", candidates: ["p-4", "m-2", "p-4"], blocks: ["hero"] }];
  const b = () => [{ type: "page", id: "b", candidates: [], blocks: [] }];
  assert.equal(JSON.stringify(await collect(a, b)), JSON.stringify(await collect(b, a)));
  await assert.rejects(collect(a, a), /Duplicate/);
  await assert.rejects(
    collect(() => [{ ...a()[0], candidates: ["é".repeat(2 * 1024 * 1024)] }]),
    /limit/,
  );
  await assert.rejects(collect(), /sources/);
});
