import type {
  CloudFrontendOptions,
  HostCatalogOptions,
  HostWordPressOptions,
  TransportManifest,
} from "@crosswindcss/cloud/frontend";

type NextOptions<T> = Omit<T, "fetch" | "revalidate"> & {
  manifestTimeoutMs?: number;
  beforeRevalidate?: (manifest: TransportManifest<T>) => void | Promise<void>;
  paths?: { path: string; type: "page" | "layout" }[];
};

export type CrosswindOptions =
  | NextOptions<CloudFrontendOptions>
  | NextOptions<HostWordPressOptions>
  | NextOptions<HostCatalogOptions>;

export function createCrosswind<T extends CrosswindOptions>(
  options: T,
): {
  readManifest: () => Promise<TransportManifest<T>>;
  POST: (request: Request) => Promise<Response>;
};
