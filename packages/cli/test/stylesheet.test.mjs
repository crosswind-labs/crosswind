import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { styles } from "../lib/stylesheet.mjs";

test("check --compare refuses legacy JS configuration before running Tailwind", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cw-styles-")));
  t.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(
    join(root, "app.css"),
    '@import "tailwindcss";\n@config "./tailwind.config.cjs";',
  );
  await writeFile(join(root, "tailwind.config.cjs"), 'module.exports = { separator: "|" };');
  const project = { root, config: { css: "app.css" } };
  for (const compare of [false, true])
    await assert.rejects(styles(project, {}, {}, { compare }), {
      code: "CW_TAILWIND_CONFIG",
      message: /tailwind.config.cjs.*app.css.*separator/,
    });
});
