// Only the isolated executor may load the site's selector and stylesheet.
// Keep the shared compiler independent of the contents of each release.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileCandidates } from "./v3.mjs";
import { compileSelection } from "./selection.mjs";

export function compile(snapshot) {
  const runtime = createRequire(__filename)("./assets/crosswind/selector.cjs");
  const css = readFileSync(join(__dirname, "assets/crosswind/site.css"), "utf8");
  return compileSelection(
    { compiler: { tailwind: "3.4.4" }, catalog: { entries: {} }, css },
    runtime,
    snapshot,
    compileCandidates,
  );
}
