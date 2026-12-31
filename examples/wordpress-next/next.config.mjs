import { readFileSync } from "node:fs";
const name = process.env.FIELD_BUILD || "site";
if (!/^[a-z0-9-]+$/.test(name)) throw Error("Invalid build directory.");
export default {
  distDir: ".next-" + name,
  generateBuildId: () => JSON.parse(readFileSync(".crosswind/build.json", "utf8")).id,
  devIndicators: false,
  poweredByHeader: false,
};
