import { FilesystemDisk } from "./FilesystemDisk.mjs";
import { S3Disk } from "./S3Disk.mjs";
import { R2Disk } from "./R2Disk.mjs";

/** Laravel-inspired disk manager. Configuration and clients belong to the caller. */
export class Storage {
  #drivers = new Map();
  #disks = new Map();
  #instances = new Map();
  constructor() {
    this.extend("local", (options) => FilesystemDisk.make(options));
    this.extend("s3", (options) => S3Disk.make(options));
    this.extend("r2", (options) => R2Disk.make(options));
  }
  static make() {
    return new this();
  }
  extend(name, factory) {
    if (this.#drivers.has(name))
      throw new Error(`Storage driver already registered: ${name}`);
    this.#drivers.set(name, factory);
    return this;
  }
  configure(name, options) {
    if (this.#disks.has(name))
      throw new Error(`Storage disk already configured: ${name}`);
    this.#disks.set(name, { ...options });
    return this;
  }
  disk(name) {
    if (this.#instances.has(name)) return this.#instances.get(name);
    const options = this.#disks.get(name);
    const factory = this.#drivers.get(options?.driver);
    if (!factory)
      throw new Error(`Storage disk or driver is not configured: ${name}`);
    const disk = factory(options);
    if (typeof disk?.put !== "function")
      throw new TypeError("A storage disk must implement put().");
    this.#instances.set(name, disk);
    return disk;
  }
}
