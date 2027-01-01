import type { Buffer } from "node:buffer";
import type { CompilationMetadata } from "@crosswindcss/compiler";
import type {
  CompilerArtifact,
  ContentEvent,
  LocalManifest,
  Snapshot,
} from "@crosswindcss/protocol";
import type { ArtifactStore } from "./artifacts.js";
import type { HostEnvironment, HostStatus } from "./host.js";
import type {
  Agency,
  ClaimedJob,
  ClaimResult,
  Environment,
  EnvironmentWithCredentials,
  Job,
  JobEvent,
  JobSummary,
  RegisteredRelease,
  Release,
  RunResult,
  StorageConfiguration,
} from "./records.js";

export * from "./artifacts.js";
export * from "./host.js";
export type * from "./records.js";
export type { LocalManifest, Snapshot } from "@crosswindcss/protocol";

export type Row = Record<string, unknown>;
export interface Database {
  query(sql: string, bindings?: unknown[]): Promise<Row[]>;
  exec(sql: string): Promise<void>;
  transaction<T>(callback: (database: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export class SqliteDatabase implements Database {
  private constructor();
  static open(file: string): Promise<SqliteDatabase>;
  query(sql: string, bindings?: unknown[]): Promise<Row[]>;
  exec(sql: string): Promise<void>;
  transaction<T>(callback: (database: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export class PostgresDatabase implements Database {
  private constructor();
  static open(url: string): Promise<PostgresDatabase>;
  query(sql: string, bindings?: unknown[]): Promise<Row[]>;
  exec(sql: string): Promise<void>;
  transaction<T>(callback: (database: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export class SecretVault {
  constructor(key: string);
  seal(value: unknown): string;
  open(value: string): unknown;
}
export function equalSecret(a: unknown, b: unknown): boolean;
export function sessionToken(options: { agency: string; secret: string; now?: number }): string;
export function readSession(
  token: string | undefined,
  secret: string,
  now?: number,
): { agency: string; expires: number } | null;
export function identifier(value: string): string;
export function siteIdentifier(value: string | number): string;
export function endpoint(value: string, options?: { local?: boolean }): string;
export class PlatformRepository {
  constructor(
    database: Database,
    vault: SecretVault,
    options?: {
      local?: boolean;
      slots?: number;
      leaseMs?: number;
      storageDrivers?: string[];
      clock?: () => number;
    },
  );
  static make(...args: ConstructorParameters<typeof PlatformRepository>): PlatformRepository;
  database: Database;
  leaseMs: number;
  clock: () => number;
  migrate(): Promise<void>;
  addAgency(value: { id: string; name: string }): Promise<void>;
  agency(id: string): Promise<Agency | undefined>;
  addEnvironment(
    agency: string,
    value: HostEnvironment & { token: string; storage: StorageConfiguration },
  ): Promise<Environment>;
  /** On update, omitted token, storage and enabled fields keep their values. */
  saveEnvironment(agency: string, value: HostEnvironment): Promise<Environment>;
  configureStorage(agency: string, id: string, storage: StorageConfiguration): Promise<void>;
  environment(
    agency: string,
    id: string,
    options: { secrets: true },
  ): Promise<EnvironmentWithCredentials>;
  environment(agency: string, id: string, options?: { secrets?: boolean }): Promise<Environment>;
  environments(agency: string): Promise<Environment[]>;
  releases(agency: string): Promise<Release[]>;
  addRelease(
    agency: string,
    environment: string,
    value: { release: string; artifactHash: string; artifactKey: string; frontendUrls: string[] },
  ): Promise<RegisteredRelease>;
  setReleaseFrontends(
    agency: string,
    environment: string,
    release: string,
    urls: string[],
    options?: { replace?: boolean },
  ): Promise<string[]>;
  setReleaseActive(agency: string, id: string, active: boolean): Promise<void>;
  event(
    database: Database,
    agency: string,
    job: string,
    phase: string,
    detail: string,
  ): Promise<void>;
  recordEvent(agency: string, job: string, phase: string, detail: string): Promise<void>;
  enqueue(agency: string, environment: string): Promise<string[]>;
  ready(limit?: number): Promise<{ id: string; environment_id: string }[]>;
  claim(id: string): Promise<ClaimResult>;
  assertCurrent(id: string, owner: string): Promise<void>;
  progress(claim: ClaimedJob, phase: string, detail: string): Promise<void>;
  renew(id: string, owner: string): Promise<void>;
  checkpoint(
    id: string,
    owner: string,
    manifest: LocalManifest,
    notifications?: string[],
  ): Promise<void>;
  finish(
    claim: ClaimedJob,
    status: Exclude<Job["status"], "running">,
    error?: string | null,
  ): Promise<void>;
  /** Release a worker slot while awaiting deployment or shutting down. */
  defer(claim: ClaimedJob, delayMs: number, detail: string): Promise<void>;
  publishedAt(id: string): Promise<number | null>;
  /** Deactivate older releases whose frontend URLs all accepted `release`. */
  retireSuperseded(agency: string, release: Release): Promise<string[]>;
  retry(agency: string, id: string): Promise<string[]>;
  jobs(
    agency: string,
    limit?: number,
    options?: { includeCurrent?: boolean },
  ): Promise<JobSummary[]>;
  job(agency: string, id: string): Promise<Job>;
  releaseJobs(agency: string, release: string): Promise<Job[]>;
  events(agency: string, id: string): Promise<JobEvent[]>;
}
export interface CompileResult {
  css: string;
  metadata: Partial<CompilationMetadata> & { [key: string]: unknown };
}
export interface Compiler {
  compile(
    input: CompilerArtifact,
    snapshot: Snapshot,
    options?: { signal?: AbortSignal },
  ): Promise<CompileResult>;
}
export class TrustedNodeCompiler implements Compiler {
  constructor(options: { trusted: true; resolveDir?: string });
  compile: Compiler["compile"];
}
export interface Queue {
  dispatch(id: string): Promise<void>;
}
export class LocalQueue implements Queue {
  dispatch(id: string): Promise<void>;
}
export class QueueBusyError extends Error {}
export class SupersededError extends Error {}
export class LeaseLostError extends SupersededError {}
export interface Invalidation {
  contentRevision: string;
  site?: string;
  siteId?: string | number;
}
/** Content adapters own the document shape inside each snapshot. */
export interface ContentSource {
  snapshot(options?: { signal?: AbortSignal }): Promise<Snapshot>;
  invalidate?(operation: string, options?: { signal?: AbortSignal }): Promise<Invalidation>;
}
export interface ManifestStore {
  read(release: string, options?: { signal?: AbortSignal }): Promise<LocalManifest>;
  write(manifest: LocalManifest, options?: { signal?: AbortSignal }): Promise<void>;
}
export type ContentSourceFactory = (environment: EnvironmentWithCredentials) => ContentSource;
export type ManifestStoreFactory = (environment: EnvironmentWithCredentials) => ManifestStore;
/** The engine requires publication operations, without a SQL/database handle. */
export type PublicationRepository = Pick<
  PlatformRepository,
  | "leaseMs"
  | "clock"
  | "environment"
  | "releases"
  | "addRelease"
  | "releaseJobs"
  | "enqueue"
  | "ready"
  | "claim"
  | "assertCurrent"
  | "renew"
  | "progress"
  | "checkpoint"
  | "finish"
  | "defer"
  | "publishedAt"
  | "retireSuperseded"
  | "recordEvent"
  | "job"
>;
export interface IntegrationEnvironment {
  project: string;
  site_id: string | number;
  content_url: string;
  credentials: { token: string; contentHeaders?: Record<string, string>; wordpressInventory?: boolean };
}
export class HttpContentSource implements ContentSource {
  constructor(environment: IntegrationEnvironment, options?: { fetch?: typeof fetch });
  snapshot(options?: { signal?: AbortSignal }): Promise<Snapshot>;
  invalidate(operation: string, options?: { signal?: AbortSignal }): Promise<Invalidation>;
}
export class HttpManifestStore implements ManifestStore {
  constructor(environment: IntegrationEnvironment, options?: { fetch?: typeof fetch });
  read(release: string, options?: { signal?: AbortSignal }): Promise<LocalManifest>;
  write(manifest: LocalManifest, options?: { signal?: AbortSignal }): Promise<void>;
}
export type DiskFactory = (configuration: StorageConfiguration) => {
  put(
    key: string,
    body: Buffer,
    metadata: { contentType: string; cacheControl: string },
  ): Promise<{ url: string }>;
};
export type Notify = (
  url: string,
  token: string,
  manifest: LocalManifest,
  options: { signal: AbortSignal },
) => Promise<void>;
export class Platform {
  constructor(options: {
    repository: PublicationRepository;
    artifacts: ArtifactStore;
    compiler: Compiler;
    queue?: Queue;
    /** Fetch the public CSS before advancing the manifest. */
    fetch?: typeof fetch;
    source?: ContentSourceFactory;
    manifests?: ManifestStoreFactory;
    disk?: DiskFactory;
    notify?: Notify;
    /** Defaults to 60 seconds and runs independently of the database lease. */
    compileTimeoutMs?: number;
    /** How long a published release waits for its frontend deployment. */
    awaitDeploymentMs?: number;
  });
  static make(options: ConstructorParameters<typeof Platform>[0]): Platform;
  repository: PublicationRepository;
  queue: Queue;
  compiler: Compiler;
  artifacts: ArtifactStore;
  disk: DiskFactory;
  notify: Notify;
  compileTimeoutMs: number;
  awaitDeploymentMs: number;
  source: ContentSourceFactory;
  manifests: ManifestStoreFactory;
  registerRelease(
    agency: string,
    environment: string,
    artifact: CompilerArtifact,
    frontendUrls: string[],
  ): Promise<RegisteredRelease>;
  release(
    agency: string,
    environment: string,
    artifact: CompilerArtifact,
    options?: { frontendUrls?: string[]; publish?: boolean; trusted?: boolean },
  ): Promise<{ release: RegisteredRelease; jobs: string[] }>;
  readiness(agency: string, environment: string, release: string): Promise<ReleaseReadiness | null>;
  /** Check active releases against the same current jobs used for Host status. */
  publicationStates(
    agency: string,
    releases: readonly Release[],
    jobs: readonly JobSummary[],
  ): Promise<HostStatus["publications"]>;
  enqueue(agency: string, environment: string): Promise<string[]>;
  accept(
    agency: string,
    environment: string,
    token: string | null,
    event: ContentEvent,
  ): Promise<string[]>;
  reconcile(): Promise<PromiseSettledResult<void>[]>;
  run(id: string, options?: { signal?: AbortSignal }): Promise<RunResult>;
}

export type Delivery = {
  status: "pending" | "failed" | "acknowledged" | "unverified" | "not_configured";
  acknowledged: string[];
  outstanding: string[];
};
/** CSS availability is tracked independently of webhook delivery. */
export type ReleaseReadiness = {
  release: string;
  active: boolean;
  jobs: (Pick<Job, "id" | "status" | "attempts"> & { delivery: Delivery })[];
} & (
  | {
      ready: true;
      delivery: Delivery;
      manifest: Pick<LocalManifest, "hash" | "cssUrl" | "bytes" | "contentRevision">;
    }
  | { ready: false; failed: boolean; reason: "pending" | "manifest_mismatch" | "manifest_unavailable"; delivery?: Delivery }
);

export interface PublicationContext {
  run: { agency_id: string };
  config: { environmentId: string };
  project: { id: string };
  signal: AbortSignal;
}
export interface PublicationCheckpoint {
  environmentId: string;
  contentRevision: string;
  jobs: string[];
  manifests?: LocalManifest[];
  deliveries?: (Delivery & { release: string; published: boolean })[];
}
export interface PublicationScope {
  environment: EnvironmentWithCredentials;
  releases: (Omit<Release, "frontend_urls"> & { frontend_urls: string[] })[];
}
interface PublicationOptions {
  runtime: () => Promise<{ repository: PublicationRepository; platform: Platform }>;
  fetch?: typeof fetch;
  pollMs?: number;
}
export class CatalogPublication {
  constructor(options: PublicationOptions);
  static make(options: PublicationOptions): CatalogPublication;
  active(context: PublicationContext, repository: PublicationRepository): Promise<PublicationScope>;
  scope(context: PublicationContext): Promise<
    PublicationScope & {
      repository: PublicationRepository;
      platform: Platform;
      source: ContentSource;
      manifests: ManifestStore;
    }
  >;
  prepare(
    context: PublicationContext & {
      publicationId: string;
    },
  ): Promise<{ status: "passed"; detail: string; data: Invalidation }>;
  publish(
    context: PublicationContext & {
      prepared: Invalidation;
      previous?: PublicationCheckpoint;
      checkpoint(data: PublicationCheckpoint): Promise<void>;
      output(line: string): Promise<void>;
    },
  ): Promise<{ status: "passed" | "failed"; detail: string; data: PublicationCheckpoint }>;
  verify(
    context: PublicationContext & {
      published: PublicationCheckpoint;
      target: {
        frontendUrl?: string;
        requirePageRevision?: boolean;
        /** Also verify the exact page revision when it can change independently of styles. */
        pageRevision?: string;
      };
    },
  ): Promise<{
    status: "passed";
    detail: string;
    data: {
      contentRevision: string;
      releases: string[];
      observed: { release: string; hash: string; href: string; checkedAt: string } & (
        | { content: "current"; contentRevision?: string; pageRevision?: string }
        | { content: "unverified" }
      );
    };
  }>;
}
