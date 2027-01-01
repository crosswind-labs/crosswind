import type {
  Compiler,
  CompilerArtifact,
  Database,
  DiskFactory,
  Delivery,
  Job,
  ReleaseReadiness,
  StorageConfiguration,
  Platform,
  PlatformRepository,
  ContentSourceFactory,
  ManifestStoreFactory,
} from "./index.js";

export const hostProtocol: 1;
export class ThreadCompiler implements Compiler {
  compile: Compiler["compile"];
}
export class HostError extends Error {
  constructor(message: string, status: number);
  status: number;
}
export type HostEnvironment = {
  id: string;
  project: string;
  name: string;
  siteId: string | number;
  contentUrl: string;
  /** Extra HTTP headers for a local integration, sealed with its credentials. */
  contentHeaders?: Record<string, string>;
  wordpressInventory?: boolean;
  frontendUrl: string;
  /** Omit to keep the stored token. */
  token?: string;
  /** Omit to keep the stored storage settings. */
  storage?: StorageConfiguration;
  /** Defaults to true on creation. Omit on update to keep the current state. */
  enabled?: boolean;
};
export type HostConfiguration = {
  agency: string;
  agencyName?: string;
  /** Concurrent jobs in distinct environments, from 1 to 32. Default 1. */
  slots?: number;
  port?: number;
  compileTimeoutMs?: number;
  bind?: string;
  environments?: HostEnvironment[];
  /** Scoped CI credentials. `environments` holds IDs, names, or `*`. */
  connectors?: { id: string; token: string; environments?: string[] }[];
};
export interface HostSettings {
  agency?: string;
  local?: boolean;
  slots?: number;
  compileTimeoutMs?: number;
  port?: number;
  bind?: string;
  connectors?: { id: string; environments: string[]; hash: string }[];
}
export interface AppliedConfiguration {
  agency: string;
  environments: {
    id: string;
    project: string;
    name: string;
    siteId: string;
    frontendUrl: string;
  }[];
  connectors: { id: string; environments: string[] }[];
}
export interface HostStatus {
  ok: boolean;
  publications: {
    environment: string;
    release: string;
    state: "ready" | "pending" | "manifest_unavailable" | "manifest_mismatch";
  }[];
  protocol: typeof hostProtocol;
  agency: string;
  environments: {
    id: string;
    project: string;
    name: string;
    enabled: boolean;
    releases: string[];
  }[];
  jobs: {
    id: string;
    environment: string;
    release: string;
    status: Job["status"];
    current: boolean;
    published: boolean;
    delivery: Delivery;
    phase: string | null;
    error: string | null;
    updatedAt: number;
  }[];
}
export interface ConnectorOptions {
  trusted?: boolean;
  scopes?: string[];
}
export interface ReleaseRegistration {
  release: {
    id: string;
    release: string;
    artifactHash: string;
    created: boolean;
    reactivated: boolean;
  };
  jobs: string[];
}
export class CssHost {
  private constructor();
  static settings(data: string): Promise<HostSettings>;
  static open(options: {
    data: string;
    local?: boolean;
    compiler?: Compiler;
    compileTimeoutMs?: number;
    disk?: DiskFactory;
    source?: ContentSourceFactory;
    manifests?: ManifestStoreFactory;
    fetch?: typeof fetch;
    log?: (line: string) => void;
  }): Promise<CssHost>;
  data: string;
  database: Database;
  platform: Platform;
  repository: PlatformRepository;
  agency(): Promise<string>;
  apply(value: HostConfiguration): Promise<AppliedConfiguration>;
  status(options?: { verify?: boolean }): Promise<HostStatus>;
  connector(route: "status", value: undefined, options: { trusted: true }): Promise<HostStatus>;
  connector(
    route: "status",
    value?: undefined,
    options?: { trusted?: false; scopes?: string[] },
  ): Promise<{ protocol: typeof hostProtocol; host: true }>;
  connector(
    route: `releases/${string}/${string}`,
    value: undefined,
    options: ConnectorOptions,
  ): Promise<ReleaseReadiness>;
  connector(
    route: "releases",
    value: {
      environment: string;
      artifact: CompilerArtifact;
      frontendUrls?: string[];
      publish?: boolean;
    },
    options: ConnectorOptions,
  ): Promise<ReleaseRegistration>;
  connector(
    route: "publish",
    value: { environment: string },
    options: ConnectorOptions,
  ): Promise<{ jobs: string[] }>;
  connector(
    route: "retry",
    value: { environment: string; job: string },
    options: { trusted: true },
  ): Promise<{ jobs: string[] }>;
  connector(
    route: "frontends",
    value: { environment: string; release?: string; replace?: boolean } & (
      | { url: string }
      | { urls: string[] }
    ),
    options: { trusted: true },
  ): Promise<{ ok: true; release: string; frontendUrls: string[] }>;
  connector(
    route: "activate" | "retire",
    value: { environment: string; release: string },
    options: { trusted: true },
  ): Promise<{ ok: true; release: string; active: boolean }>;
  wake(): void;
  drain(): Promise<void>;
  listen(options?: { port?: number; bind?: string }): Promise<{ address: string; port: number }>;
  close(): Promise<void>;
}
