import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { identifier, objectKey } from "./paths.mjs";
import { validateManifest } from "./Manifest.mjs";

/** A publication transaction: immutable object → manifest pointer → notification. */
export class StylePublisher {
  #disk;
  #store;
  #scope;
  #prefix = "styles";
  #callback = async () => {};
  #queue = Promise.resolve();
  #frozen = false;
  static make() {
    return new this();
  }
  #configure(setter) {
    if (this.#frozen)
      throw new Error(
        "A publisher cannot be reconfigured after its first publication.",
      );
    setter();
    return this;
  }
  disk(disk) {
    return this.#configure(() => {
      this.#disk = disk;
    });
  }
  manifests(store) {
    return this.#configure(() => {
      this.#store = store;
    });
  }
  scope({ site, release }) {
    return this.#configure(() => {
      this.#scope = { site: identifier(site), release: identifier(release) };
    });
  }
  prefix(prefix) {
    return this.#configure(() => {
      this.#prefix = objectKey(prefix);
    });
  }
  afterPublish(callback) {
    return this.#configure(() => {
      this.#callback = callback;
    });
  }
  publish(css, metadata = {}) {
    if (!this.#disk || !this.#store || !this.#scope)
      throw new Error("Configure disk, manifests and scope before publishing.");
    this.#frozen = true;
    const body = Buffer.from(css);
    const details = structuredClone(metadata);
    // Serialize the complete transaction. One failed upload must not poison the
    // queue or allow an older build to overwrite a newer manifest in this process.
    const next = this.#queue
      .catch(() => {})
      .then(async () => {
        const hash = createHash("sha256").update(body).digest("hex");
        const key = `${this.#prefix}/${this.#scope.site}/${this.#scope.release}/${hash}.css`;
        const asset = await this.#disk.put(key, body, {
          contentType: "text/css; charset=utf-8",
          cacheControl: "public, max-age=31536000, immutable",
        });
        const manifest = validateManifest({
          ...details,
          version: 1,
          mode: "catalog",
          ...this.#scope,
          hash,
          cssUrl: asset.url,
          bytes: body.length,
          gzipBytes: gzipSync(body).length,
          builtAt: new Date().toISOString(),
        });
        await this.#store.write(manifest);
        await this.#callback(manifest);
        return manifest;
      });
    this.#queue = next;
    return next;
  }
}
