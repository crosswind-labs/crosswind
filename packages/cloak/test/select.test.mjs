import test from "node:test";
import assert from "node:assert/strict";
import { selectCloakRelease } from "../src/select.mjs";

const artifact = {
  mappings: {
    "acf/hero": {
      variants: { primary: "used", secondary: "unused" },
      groups: [],
    },
  },
  baseEntries: ["shell"],
};
const runtime = {
  selectors: { "acf/hero": (block) => block.data.variant },
  styleBuilder: () => ({ classes: "" }),
};
const snapshot = {
  documents: [
    {
      blocks: [
        {
          name: "acf/hero",
          attrs: { className: "p-[37px]" },
          data: { variant: "primary" },
        },
      ],
    },
  ],
};

test("Cloak selection keeps the active variant and classes from content", () => {
  const selection = selectCloakRelease(artifact, runtime, snapshot);
  assert.deepEqual(selection.entries, ["shell", "used"]);
  assert.deepEqual(selection.candidates, ["p-[37px]"]);
});

const nested = (variant, name = "acf/hero") => ({
  documents: [
    {
      id: 7,
      type: "page",
      blocks: [
        {
          name: "core/group",
          attrs: {},
          innerBlocks: [{ name, attrs: { className: "p-2" }, data: { variant } }],
        },
      ],
    },
  ],
});

test("an ignored wrapper keeps the selected nested variant and registered features", () => {
  const mapped = {
    mappings: {
      "acf/hero": {
        variants: { primary: "used" },
        features: { photo: "photo" },
      },
    },
  };
  const selected = selectCloakRelease(
    mapped,
    runtime,
    nested("primary+photo+unknown"),
  );
  assert.deepEqual(selected.entries, ["photo", "used"]);
  assert.deepEqual(selected.candidates, ["p-2"]);
});

test("an unknown nested ACF block or variant identifies its document and mapping", () => {
  for (const [input, code, key] of [
    [nested("primary", "acf/heroFeature"), "CW_UNMAPPED_BLOCK", "acf/heroFeature"],
    [nested("alt"), "CW_UNMAPPED_VARIANT", "acf/hero:alt"],
    [nested("constructor"), "CW_UNMAPPED_VARIANT", "acf/hero:constructor"],
  ]) {
    assert.throws(
      () =>
        selectCloakRelease(
          artifact,
          { ...runtime, mappingFile: "registry.ts" },
          input,
        ),
      (error) => {
        assert.equal(error.code, code);
        for (const part of [code, "7", key, "registry.ts"])
          assert.ok(error.message.includes(part), part);
        return true;
      },
    );
  }
});

test("a missing selector reports the block instead of invoking an undefined router", () => {
  assert.throws(() => selectCloakRelease(artifact, {}, nested("primary")), {
    code: "CW_UNMAPPED_VARIANT",
    message: /No variant selector for acf\/hero/,
  });
});
