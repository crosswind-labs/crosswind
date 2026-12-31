import "server-only";
import { createAssetHandler } from "@crosswindcss/cloud/delivery";
import { createWordPressCrosswind, PagePendingError } from "@crosswindcss/next/delivery";
import { settings } from "../crosswind.config.mjs";
import build from "../.crosswind/build.json";

const config = settings();
if (config.transport !== build.transport)
  throw Error("Build the site again after switching transport.");

function connect() {
  if (config.transport !== "source")
    return createWordPressCrosswind({
      ...config,
      fallback: build.fallback,
      waitMs: 900,
      retain: { maxAgeMs: 90_000 },
    });
  const unavailable = () => new Response(null, { status: 404 });
  // Previously rendered HTML can still request an immutable mirror in source mode.
  const asset = createAssetHandler({
    cmsUrl: config.cmsUrl,
    assetBase: config.cmsUrl + "/wp-content/uploads/crosswind-managed",
    siteId: 1,
    allowLocalHttp: process.env.FIELD_LOCAL === "1",
  });
  return { asset, POST: unavailable };
}
const connection = connect();
export const receive = connection.POST;
export const asset = connection.asset;

export async function page(slug) {
  if (!/^[a-z0-9-]{1,96}$/.test(slug)) return null;
  async function load({ signal }) {
    const res = await fetch(`${config.cmsUrl}/wp-json/field/v1/pages/${slug}`, {
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (res.status === 404) return null;
    if (res.status === 409) throw new PagePendingError();
    if (!res.ok) throw Error("WordPress page unavailable");
    return res.json();
  }
  if (config.transport === "source") {
    const result = await load({ signal: AbortSignal.timeout(4000) });
    return (
      result && {
        ...result,
        manifest: { cssUrl: build.href },
        styleRevision: "source",
        retained: false,
      }
    );
  }
  return connection.loadPage({ route: "/" + slug, locale: "en", wordpress: true, load });
}
