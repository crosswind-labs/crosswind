import { checkEntries, compilerCatalog } from "./content.mjs";
import {
  count,
  dictionary,
  digest,
  identifier,
  invalid,
  list,
  literal,
  object,
  optional,
  shape,
  text,
} from "./fields.mjs";

export const COMPILER_FORMAT = "crosswind-compiler";
export const COMPILER_FORMATS = Object.freeze(
  /** @type {const} */ ([COMPILER_FORMAT]),
);

/** @param {unknown} format */
export function isCompilerFormat(format) {
  return format === COMPILER_FORMAT;
}

/** @param {unknown} value @param {string} path @returns {"3.4.4" | "4.3.5"} */
function tailwind(value, path) {
  if (value !== "3.4.4" && value !== "4.3.5")
    invalid(
      path,
      "Compiler version mismatch. Expected Tailwind CSS 3.4.4 or 4.3.5",
    );
  return value;
}

const identity = {
  version: literal(1),
  site: identifier,
  release: identifier,
  styleInputs: optional(literal("blocks-and-candidates-v1")),
};
const authoring = shape({
  ...identity,
  format: literal(COMPILER_FORMAT),
  compiler: shape({
    tailwind,
    stylesheets: optional(dictionary(text)),
    plugins: optional(list(text)),
  }),
  runtime: text,
  css: text,
  catalog: compilerCatalog,
  mappings: optional(object),
  baseEntries: optional(list(text)),
  baselineBytes: optional(count),
  baselineGzipBytes: optional(count),
});

/** @param {unknown} value */
export function parseCompilerInput(value) {
  const input = authoring(value, "compiler package");
  if (
    input.compiler.tailwind === "3.4.4" &&
    (input.compiler.stylesheets || input.compiler.plugins)
  )
    invalid("compiler package.compiler", "CSS imports require Tailwind 4.3.5");
  if (input.baseEntries)
    checkEntries(
      input.baseEntries,
      input.catalog.entries,
      "compiler package.baseEntries",
    );
  return input;
}

/** Check the padded base64 emitted by the compiler, including empty files.
 * @param {unknown} value @param {string} path
 */
function base64(value, path) {
  if (
    typeof value !== "string" ||
    value.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    invalid(path, "expected a base64 asset");
  return value;
}

const prepared = shape({
  ...identity,
  format: literal("crosswind-managed-release"),
  architecture: literal("portable"),
  compiler: shape({ tailwind, node: literal(24) }),
  executable: text,
  assets: optional(dictionary(base64)),
  provenance: shape({ lockfileSha256: digest, source: optional(text) }),
});

/** @param {unknown} value */
export function parsePreparedRelease(value) {
  const release = prepared(value, "prepared release");
  const assets = Object.entries(release.assets ?? {});
  if (assets.length > 256) invalid("prepared release.assets", "too many files");
  let bytes = 0;
  for (const [path, data] of assets) {
    const parts = path.split("/");
    if (
      parts.shift() !== "assets" ||
      !parts.length ||
      parts.length > 17 ||
      parts.some(
        (part) =>
          !part || part === "." || part === ".." || /[\\:\0]/.test(part),
      )
    )
      invalid(
        "prepared release.assets",
        "expected a relative file path under assets/",
      );
    bytes +=
      (data.length / 4) * 3 -
      (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (bytes > 20 * 1024 * 1024)
      invalid("prepared release.assets", "over 20 MiB");
  }
  return release;
}

/** @param {unknown} value */
export function parseCompilerArtifact(value) {
  const { format } = object(value, "compiler package");
  if (format === COMPILER_FORMAT) return parseCompilerInput(value);
  if (format === "crosswind-managed-release")
    return parsePreparedRelease(value);
  return invalid("compiler package.format", "unsupported compiler artifact");
}
