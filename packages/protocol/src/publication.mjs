import {
  count,
  digest,
  identifier,
  invalid,
  literal,
  optional,
  positive,
  shape,
  text,
} from "./fields.mjs";

const identity = { version: literal(1), site: identifier, release: identifier };
const stylesheet = {
  ...identity,
  hash: digest,
  cssUrl: text,
  bytes: count,
  brotliBytes: optional(count),
};
const local = shape({
  ...stylesheet,
  gzipBytes: count,
  mode: optional(literal("catalog")),
  builtAt: optional(text),
  contentRevision: optional(text),
});
const managed = shape({
  ...stylesheet,
  publication: positive,
  generation: positive,
  publishedAt: count,
  gzipBytes: optional(count),
  contentRevision: text,
});

/**
 * @param {{site: string, release: string, cssUrl: string}} manifest
 * @param {Partial<import("./index.js").ManifestScope>} scope
 */
function stylesheetUrl(manifest, scope) {
  for (const key of /** @type {const} */ (["site", "release"])) {
    if (scope[key] !== undefined && manifest[key] !== scope[key])
      throw new TypeError(`CSS manifest ${key} does not match this frontend.`);
  }
  let url;
  try {
    url = new URL(manifest.cssUrl);
  } catch {
    invalid("stylesheet URL");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  )
    invalid("stylesheet URL");
  return url;
}

/**
 * @param {unknown} value
 * @param {Partial<import("./index.js").ManifestScope>} [scope]
 * @returns {ReturnType<typeof local> & Record<string, unknown>}
 */
export function parseLocalManifest(value, scope = {}) {
  const manifest = local(value, "CSS manifest");
  stylesheetUrl(manifest, scope);
  return manifest;
}

/** @param {unknown} value @param {Partial<import("./index.js").ManifestScope>} [scope] */
export function parseManagedManifest(value, scope = {}) {
  const manifest = managed(value, "managed manifest");
  if (stylesheetUrl(manifest, scope).search) invalid("stylesheet URL");
  return manifest;
}

const evidence = {
  ...identity,
  environment: identifier,
  generation: positive,
  observedAt: count,
  /** @param {unknown} value @param {string} path */
  result(value, path) {
    return value === "verified" || value === "failed"
      ? value
      : invalid(path, "expected verified or failed");
  },
  code: optional(text),
};
const receipt = shape({ ...evidence, receiver: text });
const observation = shape({
  ...evidence,
  route: text,
  contentRevision: text,
  pageRevision: optional(text),
  hash: digest,
});

/**
 * @template {Record<string, unknown>} T
 * @param {T} value
 * @param {Partial<T> | undefined} target
 * @param {(keyof T)[]} keys
 */
function match(value, target, keys) {
  if (value.result === "failed" && !value.code)
    invalid("evidence.code", "expected an error code for a failed check");
  if (target === undefined) return;
  for (const key of keys)
    if (value[key] !== target[key])
      invalid(`evidence.${String(key)}`, "does not match the expected target");
}

const targetKeys = /** @type {const} */ ([
  "site",
  "release",
  "environment",
  "generation",
]);

/**
 * @param {unknown} value
 * @param {import("./index.js").DeliveryTarget & { receiver: string }} [target]
 */
export function parseReceipt(value, target) {
  const parsed = receipt(value, "receipt");
  match(parsed, target, [...targetKeys, "receiver"]);
  return parsed;
}

/**
 * @param {unknown} value
 * @param {import("./index.js").DeliveryTarget & { route: string, hash: string, contentRevision: string, pageRevision?: string }} [target]
 */
export function parseRouteObservation(value, target) {
  const parsed = observation(value, "route observation");
  match(parsed, target, [
    ...targetKeys,
    "route",
    "hash",
    "contentRevision",
    "pageRevision",
  ]);
  return parsed;
}
