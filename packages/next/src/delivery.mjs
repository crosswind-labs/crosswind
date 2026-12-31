import "server-only";
import {
  createAssetHandler,
  createPageLoader,
  createWordPressDelivery,
  validateFallback,
} from "@crosswindcss/cloud/delivery";
import { createCrosswind } from "./cloud.mjs";

export { PagePendingError, pageRetryResponse } from "@crosswindcss/cloud/delivery";

export function createWordPressCrosswind({
  cmsUrl,
  siteId,
  allowLocalHttp,
  fallback,
  assetTimeoutMs,
  publishTimeoutMs,
  waitMs,
  pollMs,
  retain,
  beforeRevalidate,
  ...config
}) {
  const { assetBase } = validateFallback(fallback, { ...config, cmsUrl, siteId, allowLocalHttp });
  const mirror = { cmsUrl, siteId, allowLocalHttp, assetBase };
  const asset = createAssetHandler({ ...mirror, timeoutMs: assetTimeoutMs });
  const delivery = createWordPressDelivery({ ...config, ...mirror, publishTimeoutMs });
  const loadPage = createPageLoader({ delivery, waitMs, pollMs, retain });
  const { POST } = createCrosswind({
    ...config,
    scope: delivery.scope,
    cmsUrl,
    allowLocalHttp,
    async beforeRevalidate(manifest) {
      // A signed notification alone does not prove WordPress can serve this CSS.
      const state = await delivery.publish(manifest);
      await beforeRevalidate?.(state.manifest);
    },
  });
  return { loadPage, asset, POST };
}
