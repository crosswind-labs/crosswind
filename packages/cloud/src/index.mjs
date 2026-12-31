import { createHash } from "node:crypto";
import { verifyWebhook } from "@crosswindcss/protocol/webhook";
import { isIP } from "node:net";
import { parseManagedManifest, parsePreparedRelease } from "@crosswindcss/protocol";

export class CloudError extends Error {
  constructor(code, status = 400, requestId) {
    super(code);
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}
export function serviceUrl(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "127.0.0.1")
    )
  )
    throw new CloudError("HTTPS_SERVICE_URL_REQUIRED");
  return url.href.replace(/\/$/, "");
}
export function validateCandidateUrl(value) {
  if (typeof value !== "string" || value.length > 2048)
    throw new CloudError("INVALID_CANDIDATE_URL");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new CloudError("INVALID_CANDIDATE_URL");
  }
  if (
    url.href.length > 2048 || !/^https:\/\/[^/]+/i.test(value) ||
    /[?#\\\s]/.test(value) || /^https:\/\/[^/]*@/i.test(value) ||
    url.username || url.password || url.port || !url.hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal|test|invalid)\.?$/i.test(url.hostname) ||
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  ) throw new CloudError("INVALID_CANDIDATE_URL");
  return url.href;
}

function setupTarget(release, url) {
  if (release !== undefined && (typeof release !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(release)))
    throw new CloudError("INVALID_RELEASE");
  if (url !== undefined && !release) throw new CloudError("RELEASE_REQUIRED");
  return {
    ...(release ? { release } : {}),
    ...(url !== undefined ? { url: validateCandidateUrl(url) } : {}),
  };
}

export function scopePath(scope) {
  for (const field of ["org", "site", "environment"])
    if (
      typeof scope?.[field] !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(scope[field])
    )
      throw new CloudError("INVALID_SCOPE");
  return `/v1/orgs/${scope.org}/sites/${scope.site}/environments/${scope.environment}`;
}
export function validateRelease(value, site) {
  let parsed;
  try {
    parsed = parsePreparedRelease(value);
  } catch {
    throw new CloudError("UNSUPPORTED_RELEASE_PACKAGE");
  }
  if (parsed.site !== site || parsed.release.length > 96)
    throw new CloudError("UNSUPPORTED_RELEASE_PACKAGE");
  return parsed;
}
export async function boundedBody(response, limit) {
  const chunks = [];
  let size = 0;
  if (response.body)
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new CloudError("RESPONSE_TOO_LARGE", 502);
      chunks.push(chunk);
    }
  return Buffer.concat(chunks);
}
export class CloudClient {
  constructor({ apiUrl, token, scope, fetch: fetcher }) {
    this.apiUrl = serviceUrl(apiUrl);
    this.token = token;
    this.scope = scope;
    this.fetch = fetcher;
    if (scope) scopePath(scope);
  }
  async request(path, { method = "GET", body, headers = {}, signal } = {}) {
    if (!path.startsWith("/v1/") || path.includes("..") || path.includes("#"))
      throw new CloudError("INVALID_API_PATH");
    // Resolve on every request so a server-side credential provider can rotate
    // without rebuilding or restarting a frontend deployment.
    let token = this.token;
    if (typeof token === "function") {
      try {
        token = await token();
      } catch {
        throw new CloudError("TOKEN_PROVIDER_FAILED", 503);
      }
      if (typeof token !== "string" || !token || /[\r\n]/.test(token))
        throw new CloudError("INVALID_TOKEN_PROVIDER");
    }
    const timeout = AbortSignal.timeout(30000);
    const response = await (this.fetch ?? globalThis.fetch)(
      `${this.apiUrl}${path}`,
      {
        method,
        headers: {
          ...headers,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: "no-store",
      },
    );
    const bytes = await boundedBody(response, 2 * 1024 * 1024);
    let value;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new CloudError("INVALID_API_RESPONSE", 502);
    }
    if (!response.ok)
      throw new CloudError(
        value?.error?.code ?? "API_REQUEST_FAILED",
        response.status,
        value?.error?.requestId,
      );
    return value;
  }
  scoped(tail = "", options) {
    if (!this.scope) throw new CloudError("PROJECT_NOT_CONNECTED");
    return this.request(`${scopePath(this.scope)}${tail}`, options);
  }
  async upload(purpose, bytes) {
    const ticket = await this.#upload(purpose, bytes, false);
    return ticket.uploadId;
  }
  async #upload(purpose, bytes, checkRelease) {
    if (
      !["release", "snapshot"].includes(purpose) ||
      !(bytes instanceof Uint8Array) ||
      !bytes.length ||
      bytes.length > (purpose === "release" ? 32 : 4) * 1024 * 1024
    )
      throw new CloudError("INVALID_UPLOAD");
    let release;
    if (checkRelease) {
      if (!this.scope) throw new CloudError("PROJECT_NOT_CONNECTED");
      let pkg;
      try {
        const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        pkg = JSON.parse(input.toString("utf8"));
      } catch {
        throw new CloudError("INVALID_JSON");
      }
      release = validateRelease(pkg, this.scope.site).release;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const ticket = await this.scoped("/uploads", {
      method: "POST",
      body: {
        purpose,
        sha256,
        bytes: bytes.length,
        ...(checkRelease ? { release } : {}),
      },
    });
    if (ticket.registered === true) {
      if (
        !checkRelease ||
        ticket.release !== release ||
        ticket.sha256 !== sha256 ||
        ticket.bytes !== bytes.length
      )
        throw new CloudError("INVALID_UPLOAD_RESPONSE", 502);
      return { release };
    }
    const url = new URL(ticket.url);
    if (
      url.username ||
      url.password ||
      url.hash ||
      !(
        url.protocol === "https:" ||
        (new URL(this.apiUrl).hostname === "127.0.0.1" &&
          url.protocol === "http:" &&
          url.hostname === "127.0.0.1")
      )
    )
      throw new CloudError("UNSAFE_UPLOAD_URL");
    // Upload capabilities have their own headers. Never forward the API credential.
    const response = await (this.fetch ?? globalThis.fetch)(url, {
      method: "PUT",
      headers: ticket.headers,
      body: bytes,
      redirect: "error",
      // Release bundles can approach 32 MiB, including on slow connections.
      // Managed upload capabilities remain valid for 10 minutes.
      signal: AbortSignal.timeout(300000),
    });
    await boundedBody(response, 16384);
    if (!response.ok) throw new CloudError("UPLOAD_FAILED", response.status);
    return { uploadId: ticket.uploadId };
  }
  async publishRelease(bytes, { activate = false } = {}) {
    const prepared = await this.#upload("release", bytes, true);
    const release = prepared.release
      ? prepared
      : await this.scoped("/releases", {
          method: "POST",
          body: { uploadId: prepared.uploadId },
        });
    const result = { release: release.release, registered: true };
    if (activate)
      result.activation = await this.scoped(
        `/releases/${release.release}/activate`,
        { method: "POST", body: {} },
      );
    return result;
  }
  retirementPolicy() {
    return this.scoped("/retirement-policy");
  }
  configureRetirementPolicy(policy) {
    return this.scoped("/retirement-policy", { method: "PATCH", body: policy });
  }
  cutover(release, action, operation) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(release ?? "") ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(operation ?? "") ||
        !["begin", "complete", "cancel"].includes(action))
      throw new CloudError("INVALID_CUTOVER");
    return this.scoped(`/releases/${release}/cutover/${action}`, { method: "POST", body: { operation } });
  }
  async pushSnapshot(bytes, sequence) {
    if (!Number.isSafeInteger(sequence) || sequence < 1)
      throw new CloudError("MONOTONIC_SEQUENCE_REQUIRED");
    const uploadId = await this.upload("snapshot", bytes);
    return this.scoped("/snapshots", {
      method: "POST",
      body: { uploadId, sequence },
    });
  }
  setup({ release, url, signal } = {}) {
    const query = new URLSearchParams(setupTarget(release, url));
    return this.scoped(query.size ? `/setup?${query}` : "/setup", { signal });
  }
  check(name, release, url) {
    if (
      !["content", "receiver", "publication", "frontend", "candidate", "live"].includes(name)
    )
      throw new CloudError("INVALID_CHECK");
    if (name === "candidate" && !url) throw new CloudError("CANDIDATE_URL_REQUIRED");
    if (name !== "candidate" && url !== undefined) throw new CloudError("INVALID_CHECK");
    return this.scoped(`/checks/${name}`, {
      method: "POST",
      body: setupTarget(release, url),
    });
  }
  async manifest(release, assetOrigin, { signal } = {}) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(release ?? ""))
      throw new CloudError("INVALID_RELEASE");
    const manifest = await this.scoped(`/manifests/${release}`, { signal });
    validateManifest(manifest, { site: this.scope.site, release, assetOrigin });
    return manifest;
  }
}
export function validateManifest(value, { site, release, assetOrigin }) {
  let manifest;
  try {
    manifest = parseManagedManifest(value, { site, release });
  } catch {
    throw new CloudError("INVALID_MANIFEST", 502);
  }
  if (
    !site ||
    !release ||
    manifest.bytes > 1024 * 1024 ||
    new URL(manifest.cssUrl).origin !== new URL(serviceUrl(assetOrigin)).origin
  )
    throw new CloudError("INVALID_MANIFEST", 502);
  return manifest;
}
// Remix v2's default Fetch implementation supports the Response constructor.
function receiverJson(value) {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function receiveManagedNotification(
  request,
  {
    secret,
    previousSecret,
    scope,
    release,
    assetOrigin,
    readManifest,
    revalidate,
    now = Date.now(),
  },
) {
  scopePath(scope);
  if (request.method !== "POST")
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "POST" },
    });
  if (
    typeof secret !== "string" ||
    secret.length < 32 ||
    (previousSecret !== undefined &&
      (typeof previousSecret !== "string" || previousSecret.length < 32))
  )
    return new Response("Receiver not configured", { status: 503 });
  if (Number(request.headers.get("content-length")) > 16384)
    return new Response("Payload too large", { status: 413 });
  let body;
  try {
    body = await boundedBody(request, 16384);
  } catch {
    return new Response("Payload too large", { status: 413 });
  }
  const timestamp = request.headers.get("x-crosswind-timestamp"),
    signature = request.headers.get("x-crosswind-signature");
  if (
    !/^v1=[a-f0-9]{64}$/.test(signature ?? "") ||
    ![secret, ...(previousSecret === undefined ? [] : [previousSecret])]
      .map((key) => verifyWebhook({ secret: key, signature: signature.slice(3), timestamp, body, now }))
      .some(Boolean)
  )
    return new Response("Invalid signature", { status: 401 });
  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return new Response("Invalid payload", { status: 400 });
  }
  if (event?.event === "crosswind.connection.check") {
    if (
      event.version !== 1 ||
      !/^[a-f0-9]{48}$/.test(event.challenge ?? "") ||
      ["org", "site", "environment"].some((k) => event.scope?.[k] !== scope[k])
    )
      return new Response("Scope mismatch", { status: 409 });
    // A diagnostic must not invalidate a cache or need an existing publication.
    return receiverJson({ ok: true, challenge: event.challenge });
  }
  if (
    event?.event !== "crosswind.manifest.published" ||
    ["org", "site", "environment"].some((k) => event.scope?.[k] !== scope[k]) ||
    event.manifest?.site !== scope.site ||
    event.manifest?.release !== release
  )
    return new Response("Release mismatch", { status: 409 });
  try {
    const manifest = validateManifest(await readManifest(), {
      site: scope.site,
      release,
      assetOrigin,
    });
    await revalidate(manifest);
    return receiverJson({ ok: true, generation: manifest.generation });
  } catch {
    return new Response("Manifest or revalidation unavailable", {
      status: 503,
    });
  }
}
