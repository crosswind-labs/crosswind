import type { ManagedManifest, PreparedRelease } from "@crosswindcss/protocol";
export type { ManagedManifest } from "@crosswindcss/protocol";

export type Scope = { org: string; site: string; environment: string };
export type CheckName = "content" | "receiver" | "publication" | "frontend" | "candidate" | "live";
export interface SetupCheck {
  status: "pending" | "passed" | "failed" | "stale";
  code?: string;
  at?: number;
  target?: string;
  release?: string;
  generation?: number;
  jobId?: string;
  publication?: number;
  hash?: string;
  sourceSequence?: number;
  documentCount?: number;
}
export interface SetupStatus {
  scope: Scope;
  at: number;
  generation: number;
  release?: string;
  websiteUrl: string;
  notificationUrl: string;
  contentUrl: string;
  hasContentSecret: boolean;
  hasNotificationSecret: boolean;
  canAddEnvironment: boolean;
  connection?: { at: number };
  content: {
    accepted: boolean;
    sequence: number;
    revision?: string;
    acceptedAt?: number;
    documentCount?: number;
    siteId?: number | string;
  };
  releases: { registered: number; active: string[] };
  checks: Record<CheckName, SetupCheck>;
  job?: {
    id: string;
    release: string;
    generation: number;
    status: "queued" | "running" | "published" | "failed" | "superseded";
    notification?: "pending" | "delivered" | "failed" | "skipped";
    phase: string;
    updatedAt: number;
    hash?: string;
    publication?: number;
  };
  delivery?: {
    release: string;
    generation: number;
    jobId?: string;
    publication?: number;
    required: number;
    delivered: number;
    receivers: {
      id: string;
      origin: string;
      kind: "default" | "release" | "preview";
      status: "pending" | "delivered" | "failed";
      attempts: number;
      at?: number;
      code?: string;
    }[];
  };
}
export type RetirementPolicy = {
  keep: number | null;
  primary?: string;
  retained: string[];
  previewReceivers?: Record<string, string[]>;
  cutover?: { id: string; release: string; previous: string; candidates: string[]; startedAt: number };
  lastCutover?: { id: string; release: string; retired: string[] };
};
export class CloudError extends Error {
  code: string;
  status: number;
  requestId?: string;
  constructor(code: string, status?: number, requestId?: string);
}
export function serviceUrl(value: string): string;
export function validateCandidateUrl(value: string): string;
export function scopePath(scope: Scope): string;
export function validateRelease(value: unknown, site: string): PreparedRelease;
export function boundedBody(
  response: Response | Request,
  limit: number,
): Promise<Buffer>;
export class CloudClient {
  constructor(options: {
    apiUrl: string;
    token?: string | (() => string | Promise<string>);
    scope?: Scope;
    fetch?: typeof fetch;
  });
  request<T = any>(
    path: string,
    options?: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    },
  ): Promise<T>;
  scoped<T = any>(
    tail?: string,
    options?: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    },
  ): Promise<T>;
  upload(purpose: "release" | "snapshot", bytes: Uint8Array): Promise<string>;
  publishRelease(
    bytes: Uint8Array,
    options?: { activate?: boolean },
  ): Promise<{ release: string; registered: boolean; activation?: unknown }>;
  retirementPolicy(): Promise<RetirementPolicy>;
  configureRetirementPolicy(policy: { keep: number | null; primary?: string; retained?: string[]; previewReceivers?: Record<string, string[]> }): Promise<RetirementPolicy>;
  cutover(release: string, action: "begin" | "complete" | "cancel", operation: string): Promise<RetirementPolicy>;
  pushSnapshot(bytes: Uint8Array, sequence: number): Promise<unknown>;
  setup(options?: { release?: string; url?: string; signal?: AbortSignal }): Promise<SetupStatus>;
  check(
    name: Exclude<CheckName, "candidate">,
    release?: string,
  ): Promise<SetupStatus & { ok: boolean; code: string }>;
  check(
    name: "candidate", release: string, url: string,
  ): Promise<SetupStatus & { ok: boolean; code: string }>;
  manifest(release: string, assetOrigin: string, options?: { signal?: AbortSignal }): Promise<ManagedManifest>;
}
export function validateManifest(
  value: unknown,
  options: { site: string; release: string; assetOrigin: string },
): ManagedManifest;
export function receiveManagedNotification(
  request: Request,
  options: {
    secret: string;
    previousSecret?: string;
    scope: Scope;
    release: string;
    readManifest: () => Promise<ManagedManifest>;
    assetOrigin: string;
    revalidate: (manifest: ManagedManifest) => void | Promise<void>;
    now?: number;
  },
): Promise<Response>;
