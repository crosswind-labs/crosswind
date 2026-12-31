export function objectKey(value) {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(value) ||
    value
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new TypeError(
      "Storage keys must be relative paths without traversal or empty segments.",
    );
  }
  return value;
}

export function publicUrl(base, key) {
  const url = new URL(base);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new TypeError(
      "A public HTTP(S) base URL without credentials or a query is required.",
    );
  }
  return `${url.href.replace(/\/$/, "")}/${objectKey(key)}`;
}

export function identifier(value) {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
  ) {
    throw new TypeError(
      "Site and release identifiers must contain only letters, numbers, hyphens and underscores.",
    );
  }
  return value;
}
