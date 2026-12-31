import type { LocalManifest } from "@crosswindcss/protocol";
import type { ManagedManifest, Scope } from "./index.js";

interface Binding<Manifest> {
  scope: Scope;
  release: string;
  assetOrigin: string;
  /** Purge externally cached HTML after the signed receiver reads the current manifest. */
  revalidate?: (manifest: Manifest) => void | Promise<void>;
  fetch?: typeof fetch;
}

export interface CloudFrontendOptions extends Binding<ManagedManifest> {
  transport?: "cloud";
  apiUrl: string;
  readToken: string | (() => string | Promise<string>);
  notificationSecret: string;
  previousNotificationSecret?: string;
  catalogToken?: never;
  catalogUrl?: never;
}

interface HostOptions {
  transport: "host";
  catalogToken: string;
  allowLocalHttp?: boolean;
  apiUrl?: never;
  readToken?: never;
  previousNotificationSecret?: never;
}

export interface HostCatalogOptions extends Binding<LocalManifest>, HostOptions {
  /** Enrolled content URL. The manifest is read from its /manifest route. */
  catalogUrl: string;
  cmsUrl?: never;
}

export interface HostWordPressOptions extends Binding<ManagedManifest>, HostOptions {
  /** WordPress home URL with paired publication enabled. */
  cmsUrl: string;
  catalogUrl?: never;
}

export type FrontendOptions = CloudFrontendOptions | HostWordPressOptions | HostCatalogOptions;
export interface Transport<Manifest> {
  readManifest(options?: { signal?: AbortSignal }): Promise<Manifest>;
  receive(request: Request): Promise<Response>;
}
export type TransportManifest<T> = T extends HostCatalogOptions ? LocalManifest : ManagedManifest;
export function createTransport<T extends FrontendOptions>(
  options: T,
): Transport<TransportManifest<T>>;

export type Stylesheet = { rel: "stylesheet"; href: string };
export type RouteHandler = (event: { request: Request }) => Promise<Response>;

export function createFrontend(options: FrontendOptions): {
  stylesheet(): Promise<Stylesheet>;
  receive(request: Request): Promise<Response>;
};
export function createPageHandlers(options: FrontendOptions): {
  load(): Promise<{ crosswind: Stylesheet }>;
  handle: RouteHandler;
};
