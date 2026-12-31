// Check wire data in place. Keep extension fields and avoid copying large inventories.
// The field layout also gives TypeScript the return type checked in test/parity.mts.

/** @template T @typedef {(value: unknown, path: string) => T} Parser */
/** @param {string} path @param {string} [reason] @returns {never} */
export function invalid(path, reason) {
  throw new TypeError(`Invalid ${path}${reason ? ` (${reason})` : ""}.`);
}

/** @param {unknown} value @param {string} path */
export function object(value, path) {
  if (
    !value ||
    typeof value !== "object" ||
    Object.prototype.toString.call(value) !== "[object Object]"
  )
    invalid(path, "expected an object");
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @template {Record<string, Parser<unknown>>} Fields
 * @typedef {{
 *   [K in keyof Fields as undefined extends ReturnType<Fields[K]> ? never : K]: ReturnType<Fields[K]>
 * } & {
 *   [K in keyof Fields as undefined extends ReturnType<Fields[K]> ? K : never]?: Exclude<ReturnType<Fields[K]>, undefined>
 * }} Parsed
 */

/**
 * @template {Record<string, Parser<unknown>>} Fields
 * @param {Fields} fields
 * @returns {Parser<Parsed<Fields>>}
 */
export function shape(fields) {
  const checks = Object.entries(fields);
  return (value, path) => {
    const record = object(value, path);
    for (const [key, check] of checks)
      check(
        Object.hasOwn(record, key) ? record[key] : undefined,
        `${path}.${key}`,
      );
    return /** @type {Parsed<Fields>} */ (record);
  };
}

/** @template T @param {Parser<T>} parse @returns {Parser<T | undefined>} */
export function optional(parse) {
  return (value, path) =>
    value === undefined ? undefined : parse(value, path);
}

/** @template {string | number} T @param {T} expected @returns {Parser<T>} */
export function literal(expected) {
  return (value, path) =>
    value === expected ? expected : invalid(path, `expected ${expected}`);
}

/** @template T @param {Parser<T>} parse @returns {Parser<T[]>} */
export function list(parse) {
  return (value, path) => {
    if (!Array.isArray(value)) invalid(path, "expected an array");
    for (let index = 0; index < value.length; index++)
      parse(value[index], `${path}[${index}]`);
    return value;
  };
}

/** @template T @param {Parser<T>} parse @returns {Parser<Record<string, T>>} */
export function dictionary(parse) {
  return (value, path) => {
    const record = object(value, path);
    for (const key of Object.keys(record)) {
      if (!key.trim()) invalid(path, "empty key");
      parse(record[key], `${path}[${JSON.stringify(key)}]`);
    }
    return /** @type {Record<string, T>} */ (record);
  };
}

/** @param {unknown} value @param {string} path */
export function text(value, path) {
  return typeof value === "string" && value.trim()
    ? value
    : invalid(path, "expected a nonempty string");
}

/** @param {unknown} value @param {string} path */
export function count(value, path) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid(path, "expected a nonnegative integer");
}

/** @param {unknown} value @param {string} path */
export function positive(value, path) {
  return count(value, path) || invalid(path, "expected a positive integer");
}

/** @param {unknown} value @param {string} path */
export function identifier(value, path) {
  return typeof value === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
    ? value
    : invalid(path, "expected a site or release identifier");
}

/** @param {unknown} value @param {string} path */
export function digest(value, path) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
    ? value
    : invalid(path, "expected 64 hexadecimal characters");
}
