import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export function equalSecret(a, b) {
  const digest = (value) =>
    createHash("sha256")
      .update(String(value ?? ""))
      .digest();
  return Boolean(a && b) && timingSafeEqual(digest(a), digest(b));
}
export class SecretVault {
  constructor(key) {
    this.key = Buffer.from(key ?? "", "base64");
    if (this.key.length !== 32)
      throw new Error(
        "PLATFORM_ENCRYPTION_KEY must contain 32 base64-encoded bytes.",
      );
  }
  seal(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), body]
      .map((b) => b.toString("base64url"))
      .join(".");
  }
  open(value) {
    const [iv, tag, body] = value
      .split(".")
      .map((b) => Buffer.from(b, "base64url"));
    const cipher = createDecipheriv("aes-256-gcm", this.key, iv);
    cipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([cipher.update(body), cipher.final()]).toString(),
    );
  }
}
export function sessionToken({ agency, secret, now = Date.now() }) {
  const body = Buffer.from(
    JSON.stringify({ agency, expires: now + 8 * 3600_000 }),
  ).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
export function readSession(token, secret, now = Date.now()) {
  try {
    const [body, signature, extra] = (token ?? "").split(".");
    if (
      extra ||
      !equalSecret(
        signature,
        createHmac("sha256", secret).update(body).digest("base64url"),
      )
    )
      return null;
    const value = JSON.parse(Buffer.from(body, "base64url").toString());
    return typeof value.agency === "string" && value.expires > now
      ? value
      : null;
  } catch {
    return null;
  }
}
export function identifier(value) {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
  )
    throw new Error("Invalid identifier.");
  return value;
}
export function endpoint(value, { local = false } = {}) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error(
      "Use an absolute URL without credentials or query parameters.",
    );
  if (
    !local &&
    (url.protocol !== "https:" ||
      /^(localhost|.*\.localhost|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*\])$/.test(
        url.hostname,
      ))
  )
    throw new Error("Hosted endpoints must use public HTTPS URLs.");
  return url.toString().replace(/\/$/, "");
}
/** Canonical comparison key; adapters retain their own ID type on the wire. */
export function siteIdentifier(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value
  )
    return value;
  throw new Error("Use a nonempty site ID string or a positive safe integer.");
}
