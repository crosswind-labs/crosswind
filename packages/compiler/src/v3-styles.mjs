import postcss from "postcss";
import { configurationError } from "./configuration.mjs";

export function validateV3Styles(css) {
  if (!/@(?:config|import|theme|source|plugin|utility)\b/.test(css)) return;
  postcss.parse(css).walkAtRules((rule) => {
    if (rule.name === "config")
      throw configurationError(
        "UNSUPPORTED_TAILWIND_CONFIG",
        "Export your Tailwind 3 configuration from the runtime. Remove the @config directive.",
      );
    if (
      ["theme", "source", "plugin", "utility"].includes(rule.name) ||
      (rule.name === "import" && /^['"]tailwindcss(?:['"]|\/)/.test(rule.params))
    )
      throw configurationError(
        "TAILWIND_VERSION_MISMATCH",
        "This stylesheet requires Tailwind 4. Use --tailwind 4.3.5 when building the artifact.",
      );
  });
}
