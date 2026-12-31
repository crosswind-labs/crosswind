import { SupersededError } from "./repository.mjs";
import { siteIdentifier } from "./security.mjs";

/** Transport for adapters that implement the Crosswind HTTP integration contract. */
class HttpIntegration {
  constructor(environment, { fetch: fetcher = fetch } = {}) {
    this.environment = environment;
    this.fetcher = fetcher;
  }
  async request(url, options = {}) {
    const response = await this.fetcher(url, {
      ...options,
      redirect: "error",
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
      headers: {
        ...this.environment.credentials.contentHeaders,
        "X-Crosswind-Token": this.environment.credentials.token,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 409) throw new SupersededError();
      throw Object.assign(
        new Error(`Integration endpoint returned HTTP ${response.status}.`),
        {
          retryable:
            response.status >= 500 || [408, 425, 429].includes(response.status),
        },
      );
    }
    return response.json();
  }
}

/** Reads opaque documents. CMS-specific parsing belongs to the adapter/selector. */
export class HttpContentSource extends HttpIntegration {
  #siteId;
  async snapshot({ signal } = {}) {
    const snapshot = await this.request(this.environment.content_url, {
      signal,
    });
    if (
      snapshot.version !== 1 ||
      siteIdentifier(snapshot.siteId) !==
        siteIdentifier(this.environment.site_id) ||
      snapshot.site !== this.environment.project ||
      !snapshot.publishing ||
      !Array.isArray(snapshot.documents) ||
      typeof snapshot.contentRevision !== "string" ||
      !snapshot.contentRevision
    )
      throw new Error(
        "Content inventory does not match the configured publishing environment.",
      );
    this.#siteId = snapshot.siteId;
    return snapshot;
  }
  async invalidate(operation, { signal } = {}) {
    // Preserve the provider's wire type, including integer IDs from existing adapters.
    const siteId = this.#siteId ?? (await this.snapshot({ signal })).siteId;
    const result = await this.request(
      `${this.environment.content_url}/invalidate`,
      {
        method: "POST",
        signal,
        body: JSON.stringify({
          operation,
          site: this.environment.project,
          siteId,
        }),
      },
    );
    if (
      result.ok !== true ||
      result.site !== this.environment.project ||
      siteIdentifier(result.siteId) !==
        siteIdentifier(this.environment.site_id) ||
      typeof result.contentRevision !== "string" ||
      !result.contentRevision
    )
      throw new Error("Content source did not confirm the content revision.");
    return result;
  }
}

/** Optional HTTP manifest adapter; hosted manifests can use a separate store. */
export class HttpManifestStore extends HttpIntegration {
  async read(release, { signal } = {}) {
    return this.request(
      `${this.environment.content_url}/manifest?release=${encodeURIComponent(release)}`,
      { signal },
    );
  }
  async write(manifest, { signal } = {}) {
    const result = await this.request(
      `${this.environment.content_url}/manifest`,
      {
        method: "POST",
        body: JSON.stringify(manifest),
        signal,
      },
    );
    if (result.ok !== true)
      throw new Error("Manifest store did not accept the CSS manifest.");
  }
}
