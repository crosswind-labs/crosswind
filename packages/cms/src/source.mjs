import { boundedBody, serviceUrl } from "@crosswindcss/cloud";

export function pageLimit(size = 100) {
  if (!Number.isInteger(size) || size < 1 || size > 100)
    throw new TypeError("pageSize must be 1 to 100.");
  return size;
}

export function names(values, label) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.some((value) => typeof value !== "string" || !value.trim()) ||
    new Set(values).size !== values.length
  ) {
    throw new TypeError(`Expected distinct, nonempty ${label}.`);
  }
  return values;
}

export function segment(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new TypeError("Invalid CMS path segment.");
  return value;
}

export function endpoint(base, path, params) {
  const url = new URL(`${serviceUrl(base)}/${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url;
}

export async function readPage(url, { fetch: fetcher = globalThis.fetch, authorization } = {}) {
  const response = await fetcher(url, {
    headers: { accept: "application/json", ...(authorization && { authorization }) },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel?.();
    // Some delivery APIs carry their token in the query string.
    throw new Error(`CMS request to ${url.hostname} failed (HTTP ${response.status}).`);
  }
  const bytes = await boundedBody(response, 32 * 1024 * 1024);
  return { data: JSON.parse(bytes.toString("utf8")), headers: response.headers };
}

/** Page numbers for Strapi, Payload and Storyblok; actual item offsets for Contentful. */
export async function* countedPages(read) {
  let offset = 0;
  let expected;
  for (let page = 1; ; page++) {
    const { items, total } = await read(page, offset);
    if (
      !Array.isArray(items) ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      (expected !== undefined && total !== expected) ||
      offset + items.length > total ||
      (!items.length && offset < total)
    ) {
      throw new Error("Incomplete or changing CMS pagination. Retry the inventory.");
    }
    yield* items;
    offset += items.length;
    if (offset === total) return;
    expected = total;
  }
}

export function bearer(token) {
  return token ? `Bearer ${token}` : undefined;
}

export function classKeys(extra = []) {
  if (!Array.isArray(extra) || extra.some((key) => typeof key !== "string" || !key))
    throw new TypeError("classFields must be an array of field names.");
  return new Set(["class", "className", "classNames", "cssClasses", ...extra]);
}

function addClasses(value, candidates) {
  if (typeof value === "string") {
    for (const token of value.split(/\s+/)) if (token) candidates.add(token);
  } else if (value && typeof value === "object") {
    // Localized fields and arrays of class strings both occur in delivery responses.
    for (const part of Object.values(value)) addClasses(part, candidates);
  }
}

export function document({ id, type, locale, content }, { fields, blockType, linkedEntry, visible }) {
  if (
    !((typeof id === "string" && id) || Number.isSafeInteger(id)) ||
    typeof type !== "string" ||
    !type ||
    !content ||
    typeof content !== "object"
  ) {
    throw new Error("CMS returned an invalid published document.");
  }
  const blocks = new Set(),
    candidates = new Set(),
    seen = new Set();
  const stack = [content];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    if (visible && !visible(node)) continue;
    const block = blockType(node);
    if (typeof block === "string" && block) blocks.add(block);
    if (linkedEntry) stack.push(linkedEntry(node));
    for (const [key, value] of Object.entries(node)) {
      if (fields.has(key)) addClasses(value, candidates);
      else if (value && typeof value === "object") stack.push(value);
    }
  }
  return {
    id: String(id),
    type,
    ...(locale && { locale }),
    blocks: [...blocks].sort(),
    candidates: [...candidates].sort(),
  };
}
