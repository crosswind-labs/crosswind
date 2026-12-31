import type { Manifest } from "@crosswindcss/protocol";
export type { Manifest } from "@crosswindcss/protocol";

export interface Disk {
  put(
    key: string,
    body: Uint8Array,
    metadata?: { contentType?: string; cacheControl?: string },
  ): Promise<{ key: string; url: string }>;
}
/** StylePublisher adds these fields even when reading older manifests is supported. */
export interface PublishedManifest extends Manifest {
  mode: "catalog";
  builtAt: string;
}
export interface ManifestStore {
  write(manifest: Manifest): Promise<void>;
}
export class FilesystemDisk implements Disk {
  constructor(options: { root: string; url: string });
  static make(options: { root: string; url: string }): FilesystemDisk;
  put: Disk["put"];
  url(key: string): string;
  get(key: string): Promise<Uint8Array>;
}
export interface S3Options {
  bucket: string;
  url: string;
  client?: { send(command: any): Promise<any> };
  clientConfig?: import("@aws-sdk/client-s3").S3ClientConfig;
  fetch?: typeof fetch;
  verifyAttempts?: number;
}
export class S3Disk implements Disk {
  constructor(options: S3Options);
  static make(options: S3Options): S3Disk;
  put: Disk["put"];
  url(key: string): string;
}
export class R2Disk extends S3Disk {
  constructor(
    options: S3Options & {
      accountId?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      endpoint?: string;
    },
  );
  static make(
    options: S3Options & {
      accountId?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      endpoint?: string;
    },
  ): R2Disk;
}
export class Storage {
  static make(): Storage;
  extend(name: string, factory: (options: any) => Disk): this;
  configure(
    name: string,
    options: { driver: string; [key: string]: any },
  ): this;
  disk(name: string): Disk;
}
export class StylePublisher {
  static make(): StylePublisher;
  disk(disk: Disk): this;
  manifests(store: ManifestStore): this;
  scope(scope: { site: string; release: string }): this;
  prefix(prefix: string): this;
  afterPublish(callback: (manifest: PublishedManifest) => Promise<void>): this;
  publish(
    css: string | Uint8Array,
    metadata?: Record<string, unknown>,
  ): Promise<PublishedManifest>;
}
export class HttpManifestStore implements ManifestStore {
  constructor(options: {
    url: string;
    headers?: Record<string, string>;
    fetch?: typeof fetch;
  });
  static make(options: {
    url: string;
    headers?: Record<string, string>;
    fetch?: typeof fetch;
  }): HttpManifestStore;
  write(manifest: Manifest): Promise<void>;
}
export { parseLocalManifest as validateManifest } from "@crosswindcss/protocol";
export class RevalidationWebhook {
  constructor(options: { url: string; secret: string; fetch?: typeof fetch });
  static make(options: {
    url: string;
    secret: string;
    fetch?: typeof fetch;
  }): RevalidationWebhook;
  notify(manifest: Manifest, options?: { signal?: AbortSignal }): Promise<void>;
}
/** Thrown by `notify()` when the frontend serves a different release. */
export class ReleaseMismatchError extends Error {
  url: string;
  release: string;
}
export { verifyWebhook } from "@crosswindcss/protocol/webhook";
