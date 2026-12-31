import type { ManagedManifest } from "./index.js";
import type { WordPressDelivery, WordPressPublicReader } from "./wordpress.js";

export interface PageLoaderOptions {
  delivery: Pick<WordPressDelivery, "scope" | "release" | "read"> &
    Partial<WordPressPublicReader>;
  /** Total request budget including delivery and page reads. Defaults to 1000 ms. */
  waitMs?: number;
  /** Interval between cold publication checks. Defaults to 50 ms. */
  pollMs?: number;
  /** Process-local retention is off unless both this and PageSnapshot.cache are set. */
  retain?: { maxAgeMs: number; maxEntries?: number; maxBytes?: number };
}

export interface PageSnapshot<T> {
  data: T;
  pageRevision: string;
  styleRevision: string;
  visibility: "public" | "private" | "restricted";
  /** Only provide for a publicly reusable response. Rotate accessRevision on every access change. */
  cache?: { identity: string; accessRevision: string };
}

export type PageControl =
  | null
  | { notFound: true }
  | { redirect: string | { destination: string; permanent?: boolean; statusCode?: number } };

export interface PageRequest<T, Control extends PageControl = never> {
  /** Full path and query string, beginning with /. */
  route: string;
  locale?: string;
  variants?: Record<string, string>;
  signal?: AbortSignal;
  load(context: {
    signal: AbortSignal;
  }): PageSnapshot<T> | Control | Promise<PageSnapshot<T> | Control>;
}

export interface PagePair<T> {
  data: T;
  /** For rendering only. cssUrl points to the immutable same-origin asset. */
  manifest: ManagedManifest;
  href: string;
  pageRevision: string;
  styleRevision: string;
  retained: boolean;
  ageMs: number;
}

type PageResult<Value> =
  Value extends PageSnapshot<infer T>
    ? PagePair<T>
    : Value extends { notFound: true }
      ? { notFound: true }
      : Value extends { redirect: infer R }
        ? { redirect: R }
        : null;

export interface PageLoader {
  /** Read a public WordPress page in one request. Keep load for adapters without that route. */
  <Value extends PageSnapshot<unknown> | PageControl>(
    request: Omit<PageRequest<unknown>, "load"> & {
      wordpress: true;
      load(context: { signal: AbortSignal }): Value | Promise<Value>;
    },
  ): Promise<PageResult<Value> | null>;
  <Value extends PageSnapshot<unknown> | PageControl>(
    request: Omit<PageRequest<unknown>, "load"> & {
      load(context: { signal: AbortSignal }): Value | Promise<Value>;
    },
  ): Promise<PageResult<Value>>;
  <T>(request: PageRequest<T>): Promise<PagePair<T>>;
}

export function createPageLoader(options: PageLoaderOptions): PageLoader;
export class PagePendingError extends Error {
  readonly code: "CW_PAGE_PENDING";
  readonly status: 503;
}
export function pageRetryResponse(): Response;
