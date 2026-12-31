import type {
  PageLoader,
  PageLoaderOptions,
  WordPressMirrorOptions,
} from "@crosswindcss/cloud/delivery";
import type { CrosswindOptions } from "./cloud.js";

export { PagePendingError, pageRetryResponse } from "@crosswindcss/cloud/delivery";
export type {
  PageControl,
  PagePair,
  PageRequest,
  PageSnapshot,
} from "@crosswindcss/cloud/delivery";

export type WordPressCrosswindOptions = Exclude<CrosswindOptions, { catalogUrl: string }> &
  WordPressMirrorOptions &
  Omit<PageLoaderOptions, "delivery"> & {
    /** Signing secret for the WordPress mirror, separate from the Host catalog token. */
    notificationSecret: string;
    /** Contents of .crosswind/fallback.json. Validated against the deployment scope. */
    fallback: unknown;
    assetTimeoutMs?: number;
    publishTimeoutMs?: number;
  };

export function createWordPressCrosswind(options: WordPressCrosswindOptions): {
  loadPage: PageLoader;
  asset: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
};
