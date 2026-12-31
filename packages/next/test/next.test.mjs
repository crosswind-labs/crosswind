import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import * as root from "@crosswindcss/next";
import * as live from "@crosswindcss/next/live";
import mode from "@crosswindcss/next/mode";

test("only the documented components are exported from each entry point", () => {
  assert.deepEqual(Object.keys(root), ["CrosswindStyles"]);
  assert.deepEqual(Object.keys(live), ["LiveStyles"]);
  assert.equal(createRequire(import.meta.url)("@crosswindcss/next/mode"), mode);
});

test("mode only reads project-specific environment variables for an explicit project", () => {
  const legacy = { LEGACY_CROSSWIND_ENABLED: "1", LEGACY_CROSSWIND_MODE: "catalog" };
  assert.equal(mode(legacy), "off");
  const env = { EXAMPLE_CROSSWIND_ENABLED: "1", EXAMPLE_CROSSWIND_MODE: "catalog" };
  assert.equal(mode(env, "example"), "catalog");
  assert.equal(mode({ ...env, CROSSWIND_ENABLED: "0" }, "example"), "off");
  assert.equal(mode({ ...env, CROSSWIND_MODE: "source" }, "example"), "source");
  assert.equal(mode({ CROSSWIND_ENABLED: "1" }), "source");
  assert.equal(mode({ CROSSWIND_ENABLED: "1", NODE_ENV: "production" }), "catalog");
  assert.throws(() => mode({ CROSSWIND_ENABLED: "1", CROSSWIND_MODE: "bad" }), /source or catalog/);
});
