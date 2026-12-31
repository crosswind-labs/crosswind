import { parseLocalManifest as validateManifest } from "@crosswindcss/protocol";

export { validateManifest };

/** An HTTP manifest repository, suitable for a CMS or any authenticated API. */
export class HttpManifestStore {
  #url;
  #headers;
  #fetch;
  constructor({ url, headers = {}, fetch: fetcher = fetch }) {
    this.#url = new URL(url);
    this.#headers = headers;
    this.#fetch = fetcher;
  }
  static make(options) {
    return new this(options);
  }
  async write(manifest) {
    validateManifest(manifest);
    const response = await this.#fetch(this.#url, {
      method: "POST",
      headers: { ...this.#headers, "Content-Type": "application/json" },
      body: JSON.stringify(manifest),
      signal: AbortSignal.timeout(30000),
      redirect: "error",
    });
    if (!response.ok || (await response.json()).ok !== true)
      throw new Error(`Manifest publication failed (HTTP ${response.status}).`);
  }
}
