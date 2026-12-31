import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// Tailwind 3.4.4 reads this file at execution time. Inline just that read so
// running the release never needs a copy of Tailwind's installation tree.
export function inlinePreflight(source, css) {
  const read = '_fs.default.readFileSync(_path.join(__dirname, "./css/preflight.css"), "utf8")';
  if (source.split(read).length !== 2) throw new Error("TAILWIND_PREFLIGHT_PACKAGING_CHANGED");
  return source.replace(read, () => JSON.stringify(css));
}

export const tailwindPreflight = {
  name: "tailwind-v3-preflight",
  setup(builder) {
    builder.onLoad(
      { filter: /[/\\]tailwindcss[/\\]lib[/\\]corePlugins\.js$/ },
      async ({ path }) => ({
        contents: inlinePreflight(
          await readFile(path, "utf8"),
          await readFile(join(dirname(path), "css/preflight.css"), "utf8"),
        ),
        loader: "js",
      }),
    );
  },
};
