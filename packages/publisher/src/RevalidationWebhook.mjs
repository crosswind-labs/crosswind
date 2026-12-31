import { createHmac } from "node:crypto";

export class RevalidationWebhook {
  #url;
  #secret;
  #fetch;
  constructor({ url, secret, fetch: fetcher = fetch }) {
    if (!secret) throw new TypeError("A revalidation secret is required.");
    this.#url = new URL(url);
    this.#secret = secret;
    this.#fetch = fetcher;
  }
  static make(options) {
    return new this(options);
  }
  async notify(manifest, { signal } = {}) {
    const body = JSON.stringify({
      version: 1,
      site: manifest.site,
      release: manifest.release,
      hash: manifest.hash,
      contentRevision: manifest.contentRevision,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", this.#secret)
      .update(`${timestamp}.${body}`)
      .digest("hex");
    const response = await this.#fetch(this.#url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Class-Catalog-Timestamp": timestamp,
        "X-Class-Catalog-Signature": signature,
      },
      body,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000),
      redirect: "error",
    });
    const result = await response.json().catch(() => ({}));
    // 404/405: this deployment predates the catalog route (or a catch-all
    // page swallowed POST). 409 mismatch: it is serving another release.
    if (
      response.status === 404 ||
      response.status === 405 ||
      (response.status === 409 && result.error === "CSS release mismatch")
    )
      throw new ReleaseMismatchError(this.#url.toString(), manifest.release);
    if (!response.ok || result.ok !== true)
      throw Object.assign(
        new Error(
          `CSS published. Frontend revalidation failed (HTTP ${response.status}).`,
        ),
        {
          retryable:
            response.status >= 500 || [408, 425, 429].includes(response.status),
        },
      );
  }
}

/** The frontend at this URL serves another release, e.g. before a deployment promotes. */
export class ReleaseMismatchError extends Error {
  constructor(url, release) {
    super(`The frontend is not serving release ${release} yet.`);
    this.name = "ReleaseMismatchError";
    this.url = url;
    this.release = release;
  }
}

export { verifyWebhook } from "@crosswindcss/protocol/webhook";
