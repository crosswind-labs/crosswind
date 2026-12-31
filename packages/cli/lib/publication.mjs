import { setTimeout as delay } from "node:timers/promises";
import { CloudError, serviceUrl } from "@crosswindcss/cloud";

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;

function matchesPublication(manifest, site, release, { revision, generation }) {
  try {
    serviceUrl(manifest?.cssUrl);
  } catch {
    return false;
  }
  return (
    manifest?.version === 1 &&
    manifest.site === site &&
    manifest.release === release &&
    typeof revision === "string" &&
    revision.length > 0 &&
    manifest.contentRevision === revision &&
    Number.isSafeInteger(generation) &&
    generation > 0 &&
    manifest.generation === generation &&
    /^[a-f0-9]{64}$/.test(manifest.hash ?? "")
  );
}

// Retry only the observation. The upload and activation have already happened.
async function read(client, path, signal) {
  let backoff = 1000;
  for (;;) {
    try {
      return await client.scoped(path, { signal });
    } catch (error) {
      signal.throwIfAborted();
      const limited = error.status === 429;
      if (
        !limited &&
        ![500, 502, 503, 504].includes(error.status) &&
        error.name !== "TimeoutError" &&
        !(error instanceof TypeError && error.cause)
      )
        throw error;
      await delay(limited ? 60_000 : backoff, undefined, { signal });
      backoff = Math.min(10_000, backoff * 2);
    }
  }
}

export async function waitForPublication(
  client,
  { jobId, release, timeoutMs, onPhase },
) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    if (jobId === undefined) {
      // An idempotent activation can return no job. A fresh environment can too.
      const env = await read(client, "", signal);
      if (!env.revision) throw new CloudError("PUBLICATION_REQUIRES_SNAPSHOT");
      const manifest = await read(client, `/manifests/${release}`, signal);
      if (!matchesPublication(manifest, client.scope.site, release, env))
        throw new CloudError("CURRENT_PUBLICATION_REQUIRED", 409);
      return { status: "published", manifest };
    }
    if (typeof jobId !== "string" || !idPattern.test(jobId))
      throw new CloudError("INVALID_JOB_RESPONSE", 502);
    let previousPhase;
    for (;;) {
      const job = await read(client, `/jobs/${jobId}`, signal);
      if (job?.id !== jobId || (release && job.release !== release))
        throw new CloudError("INVALID_JOB_RESPONSE", 502);
      if (job.status === "published") {
        if (
          !matchesPublication(job.manifest, client.scope.site, job.release, job)
        )
          throw new CloudError("INVALID_JOB_RESPONSE", 502);
        return job;
      }
      if (job.status === "failed" || job.status === "superseded") return job;
      if (job.status !== "queued" && job.status !== "running")
        throw new CloudError("INVALID_JOB_RESPONSE", 502);
      const phase =
        job.status === "queued"
          ? job.attempt
            ? "Waiting to retry"
            : "Queued"
          : job.phase === "publishing"
            ? "Publishing and verifying CSS"
            : "Compiling CSS";
      if (phase !== previousPhase) onPhase?.(jobId, phase);
      previousPhase = phase;
      const waitMs =
        job.status === "queued" && Number.isFinite(job.availableAt)
          ? Math.max(1000, Math.min(10_000, job.availableAt - Date.now()))
          : 1000;
      await delay(waitMs, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) {
      const timeout = new CloudError("PUBLICATION_WAIT_TIMED_OUT", 408);
      if (jobId) timeout.jobId = jobId;
      throw timeout;
    }
    throw error;
  }
}
