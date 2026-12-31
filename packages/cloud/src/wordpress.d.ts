import type { ManagedManifest, Scope } from "./index.js";
import type { PageSnapshot } from "./pages.js";
import type { FallbackManifest } from "./fallback.js";

export interface WordPressMirrorOptions {
  cmsUrl: string;
  /** Pin the numeric blog ID on a multisite installation. */
  siteId?: number;
  /** Allow HTTP on 127.0.0.1 for local development only. */
  allowLocalHttp?: boolean;
}

export interface WordPressDeliveryOptions extends WordPressMirrorOptions {
  scope: Scope;
  release: string;
  assetOrigin: string;
  notificationSecret: string;
  /** Pin the directory recorded by prepareFallback to reject a changed mirror. */
  assetBase?: string;
  fetch?: typeof fetch;
  readTimeoutMs?: number;
  publishTimeoutMs?: number;
}

export interface DeliveryState {
  revision: string;
  manifest: ManagedManifest | null;
  assetBase: string;
}

export interface WordPressDelivery extends WordPressMirrorOptions {
  readonly scope: Scope;
  readonly release: string;
  readonly assetOrigin: string;
  readonly assetBase?: string;
  read(options?: { signal?: AbortSignal }): Promise<DeliveryState>;
  publish(
    manifest: ManagedManifest,
    options?: { signal?: AbortSignal },
  ): Promise<DeliveryState & { manifest: ManagedManifest }>;
}

export interface WordPressPublicReader {
  /** Public page and verified delivery. Null means missing, undefined means an older adapter. */
  readPage(options: {
    route: string;
    locale?: string;
    variants?: Record<string, string>;
    signal?: AbortSignal;
  }): Promise<{ page: PageSnapshot<unknown>; delivery: DeliveryState } | null | undefined>;
}

export function createWordPressDelivery(
  options: WordPressDeliveryOptions,
): WordPressDelivery & WordPressPublicReader;
export function validateAssetBase(value: unknown, options: WordPressMirrorOptions): string;
export function managedCssPath(release: string, hash: string): string;
export function validateFallback(
  value: unknown,
  options: WordPressMirrorOptions & { scope: Scope; release: string; assetOrigin: string },
): FallbackManifest;
