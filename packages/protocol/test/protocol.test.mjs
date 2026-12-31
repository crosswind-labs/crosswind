import test from "node:test";
import assert from "node:assert/strict";
import { COMPILER_FORMAT, isCompilerFormat } from "../src/index.mjs";

test("compiler packages use the crosswind format", () => {
  assert.equal(COMPILER_FORMAT, "crosswind-compiler");
  assert.equal(isCompilerFormat("crosswind-compiler"), true);
  assert.equal(isCompilerFormat("cloakwp-compiler"), false);
  assert.equal(isCompilerFormat("tailwind"), false);
});
