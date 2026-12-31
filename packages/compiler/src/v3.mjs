import { assertSeparator } from "./configuration.mjs";
import { validateV3Styles } from "./v3-styles.mjs";
import autoprefixer from "autoprefixer";
import cssnano from "cssnano";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import tailwind from "tailwindcss/package.json" with { type: "json" };

/**
 * Tailwind reference compiler. Input is config, CSS, and candidate strings.
 * It does not walk a CMS document.
 */
export async function compileCandidates({ config, css, candidates, tailwindVersion }) {
  if (tailwindVersion !== undefined && tailwindVersion !== tailwind.version)
    throw new Error(
      "Compiler version mismatch. Prepare an executor with the release package’s exact Tailwind version.",
    );
  assertSeparator(config?.separator);
  validateV3Styles(css);
  const started = performance.now();
  const result = await postcss([
    tailwindcss({
      ...config,
      plugins: [...(config?.plugins ?? []), ({ config }) => assertSeparator(config("separator"))],
      content: [{ raw: [...candidates].sort().join("\n"), extension: "html" }],
    }),
    autoprefixer(),
    cssnano({
      disable: ["calc", "normalizeUrl"],
    }),
  ]).process(css, { from: undefined });
  return { css: result.css, buildMs: Math.round(performance.now() - started) };
}
