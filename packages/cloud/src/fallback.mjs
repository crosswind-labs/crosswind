import { randomUUID } from "node:crypto";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CloudError } from "./index.mjs";
import { confirmPublication, managedCssPath, parseState, publication } from "./wordpress.mjs";
import { checkDuration, fetchVerifiedCss, withDeadline } from "./verified-css.mjs";

async function atomicWrite(file, bytes, mode, signal) {
  signal.throwIfAborted();
  const directory = dirname(file);
  await mkdir(directory, { recursive: true });
  if ((await realpath(directory)) !== directory) throw new CloudError("UNSAFE_FALLBACK_DIRECTORY");
  const temporary = join(directory, `.crosswind-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode, signal });
    signal.throwIfAborted();
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

// Only a missing first publication or a pending CMS edit is worth polling.
// Configuration errors, mismatched scopes and superseded acknowledgements fail the build.
async function currentPublication(delivery, readManifest, pollMs, signal) {
  for (;;) {
    signal.throwIfAborted();
    const state = parseState(await delivery.read({ signal }), delivery);
    let candidate;
    try {
      candidate = await readManifest({ signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error?.status !== 404) {
        if (error instanceof CloudError) throw error;
        throw new CloudError("FALLBACK_MANIFEST_UNAVAILABLE", 502);
      }
      await sleep(pollMs, undefined, { signal });
      continue;
    }
    const manifest = publication(candidate, delivery);
    if (manifest.contentRevision === state.revision) {
      if (
        state.manifest?.publication >= manifest.publication ||
        state.manifest?.generation > manifest.generation
      )
        confirmPublication(state, manifest);
      return { manifest, assetBase: state.assetBase };
    }
    await sleep(pollMs, undefined, { signal });
  }
}

/** Install immutable CSS before replacing the server-only deployment pointer. */
export async function prepareFallback({
  delivery,
  readManifest,
  root = process.cwd(),
  fetch: fetcher,
  signal,
  timeoutMs = 180000,
  pollMs = 2500,
}) {
  checkDuration(pollMs);
  return withDeadline(timeoutMs, signal, "FALLBACK_TIMEOUT", async (signal) => {
    const directory = await realpath(root);
    const { manifest, assetBase } = await currentPublication(
      delivery,
      readManifest,
      pollMs,
      signal,
    );
    const pinned = { ...delivery, assetBase };
    signal.throwIfAborted();
    const ack = await delivery.publish(manifest, { signal });
    confirmPublication(parseState(ack, pinned), manifest);
    const css = await fetchVerifiedCss(manifest.cssUrl, manifest.hash, {
      fetch: fetcher,
      signal,
      bytes: manifest.bytes,
    });
    const { org, site, environment } = delivery.scope;
    const href = managedCssPath(manifest.release, manifest.hash);
    const result = {
      version: 1,
      scope: { org, site, environment },
      release: manifest.release,
      revision: manifest.contentRevision,
      assetBase,
      manifest,
      href,
    };
    await atomicWrite(join(directory, "public", href), css, 0o644, signal);
    // A save or another publication during the download invalidates this build.
    const latest = await delivery.read({ signal });
    confirmPublication(parseState(latest, pinned), manifest);
    await atomicWrite(
      join(directory, ".crosswind", "fallback.json"),
      JSON.stringify(result, null, 2) + "\n",
      0o600,
      signal,
    );
    return result;
  });
}
