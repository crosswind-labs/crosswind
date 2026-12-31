import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { objectKey, publicUrl } from "./paths.mjs";

/** Disk contract: put(key, bytes, metadata) resolves only when the object is readable. */
export class FilesystemDisk {
  #root;
  #url;
  constructor({ root, url }) {
    if (!root) throw new TypeError("A filesystem root is required.");
    this.#root = path.resolve(root);
    this.#url = url;
    publicUrl(url, "validation");
  }
  static make(options) {
    return new this(options);
  }
  url(key) {
    return publicUrl(this.#url, key);
  }
  async put(key, body, _metadata = {}) {
    const file = path.join(this.#root, objectKey(key));
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, body);
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
    // Metadata headers belong to the serving web server, not a sidecar file.
    return { key, url: this.url(key) };
  }
  async get(key) {
    return readFile(path.join(this.#root, objectKey(key)));
  }
}
