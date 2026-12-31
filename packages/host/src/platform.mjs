import {
  Storage,
  StylePublisher,
  RevalidationWebhook,
  ReleaseMismatchError,
} from "@crosswindcss/publisher";
import { SupersededError, LeaseLostError } from "./repository.mjs";
import { validatePackage } from "./artifacts.mjs";
import { equalSecret, siteIdentifier } from "./security.mjs";
import { HttpContentSource, HttpManifestStore } from "./content-source.mjs";
import { StyleCache, styleKey } from "./style-cache.mjs";
import { verifyPublicCss } from "./public-css.mjs";
import { deliveryFor, samePublication } from "./delivery.mjs";

export { HttpContentSource, HttpManifestStore } from "./content-source.mjs";

// Cancel the wait even for an adapter that ignores the signal. Only the caller
// can advance the pipeline, so a late result cannot trigger the next phase.
async function interruptible(signal, start) {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([
      cancelled.promise,
      Promise.resolve().then(start),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function compileDeadline(ms = 60_000) {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2_147_483_647)
    throw new TypeError("compileTimeoutMs must be a positive 32-bit integer.");
  return ms;
}

function retryable(error) {
  if (typeof error.retryable === "boolean") return error.retryable;
  if (error.name === "TimeoutError") return true;
  const status = error.$metadata?.httpStatusCode;
  if (status) return status >= 500 || [408, 425, 429].includes(status);
  return [
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "EPIPE",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_SOCKET",
    "SQLITE_BUSY",
    "40001",
    "40P01",
  ].includes(error.cause?.code ?? error.code);
}

export class LocalQueue {
  async dispatch(_id) {
    /* The local worker claims durable database jobs. */
  }
}
export class QueueBusyError extends Error {
  constructor() {
    super("A compiler slot is not available yet.");
    this.name = "QueueBusyError";
  }
}

export class Platform {
  #styles = new StyleCache();

  constructor({
    repository,
    artifacts,
    compiler,
    queue = new LocalQueue(),
    fetch: fetcher = fetch,
    source = (env) => new HttpContentSource(env),
    manifests = (env) => new HttpManifestStore(env),
    disk = (config) =>
      Storage.make().configure("assets", config).disk("assets"),
    notify = (url, token, manifest, options) =>
      RevalidationWebhook.make({ url, secret: token }).notify(
        manifest,
        options,
      ),
    compileTimeoutMs,
    // A new release is published before its frontend deployment is live.
    awaitDeploymentMs = 3_600_000,
  }) {
    Object.assign(this, {
      repository,
      artifacts,
      compiler,
      queue,
      fetcher,
      source,
      manifests,
      disk,
      notify,
      compileTimeoutMs: compileDeadline(compileTimeoutMs),
      awaitDeploymentMs,
    });
  }
  static make(options) {
    return new this(options);
  }
  async registerRelease(agency, environmentId, artifact, frontendUrls) {
    const environment = await this.repository.environment(
      agency,
      environmentId,
    );
    validatePackage(artifact);
    if (artifact.site !== environment.project)
      throw new Error("The compiler package belongs to a different project.");
    const stored = await this.artifacts.put(artifact);
    return this.repository.addRelease(agency, environmentId, {
      release: artifact.release,
      artifactHash: stored.hash,
      artifactKey: stored.key,
      frontendUrls,
    });
  }
  /** Register a compiler package and queue its first publication. */
  async release(
    agency,
    environmentId,
    artifact,
    { frontendUrls, publish = true, trusted = false } = {},
  ) {
    const environment = await this.repository.environment(
      agency,
      environmentId,
    );
    const fallback = `${environment.frontend_url}/api/crosswind`;
    const urls = frontendUrls ?? [fallback];
    if (!trusted) {
      // CI credentials cannot introduce webhook destinations; operators can.
      const allowed = new Set([
        fallback,
        ...(await this.repository.releases(agency))
          .filter((row) => row.environment_id === environment.id)
          .flatMap((row) => JSON.parse(row.frontend_urls)),
      ]);
      if (
        !Array.isArray(urls) ||
        !urls.length ||
        urls.some((url) => !allowed.has(url))
      )
        throw new Error(
          "Configure frontend notification URLs with an operator before using them from CI.",
        );
    }
    const release = await this.registerRelease(
      agency,
      environmentId,
      artifact,
      urls,
    );
    const prior = await this.repository.releaseJobs(agency, release.id);
    const jobs = !publish
      ? []
      : !release.created && !release.reactivated && prior.length
        ? prior.map((job) => job.id)
        : await this.enqueue(agency, environmentId);
    return { release, jobs };
  }
  async #publication(environment, release, expected, signal) {
    if (!expected) return { state: "pending" };
    try {
      const read = () => this.manifests(environment).read(release, { signal });
      const manifest = signal
        ? await interruptible(signal, read)
        : await read();
      if (
        samePublication(manifest, expected) &&
        manifest.site === environment.project &&
        manifest.release === release
      )
        return { state: "ready", manifest };
      return { state: "manifest_mismatch" };
    } catch {
      return { state: "manifest_unavailable" };
    }
  }

  // One status request shares a deadline, at most four concurrent CMS reads
  // and a single credentials lookup per enabled environment.
  async publicationStates(agency, releases, jobs) {
    const signal = AbortSignal.timeout(5000);
    const environments = new Map();
    const current = new Map(
      jobs
        .filter((job) => job.is_current)
        .map((job) => [job.release_id, job.manifest]),
    );
    const check = async (release) => {
      const id = release.environment_id;
      if (!environments.has(id))
        environments.set(
          id,
          this.repository.environment(agency, id, { secrets: true }),
        );
      const environment = await environments.get(id);
      const { state } = await this.#publication(
        environment,
        release.release,
        current.get(release.id),
        signal,
      );
      return { environment: id, release: release.release, state };
    };
    const states = new Array(releases.length);
    const pending = releases.entries();
    const worker = async () => {
      for (const [index, release] of pending) {
        states[index] = await check(release);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, releases.length) }, worker),
    );
    return states;
  }

  /** Ready once the manifest store holds this release's manifest; its frontend can then build. */
  async readiness(agency, environmentId, releaseId) {
    const environment = await this.repository.environment(
      agency,
      environmentId,
      {
        secrets: true,
      },
    );
    const release = (await this.repository.releases(agency)).find(
      (value) =>
        value.environment_id === environment.id && value.release === releaseId,
    );
    if (!release) return null;
    const jobs = await this.repository.releaseJobs(agency, release.id);
    const summaries = jobs.map((job) => ({
      id: job.id,
      status: job.status,
      attempts: job.attempts,
      delivery: deliveryFor(job, release.frontend_urls),
    }));
    // A previous job's CSS may still be live. It cannot satisfy a new publication.
    const published = release.active
      ? jobs[0]
      : jobs.find((job) => job.manifest);
    const { state: reason, manifest } = await this.#publication(
      environment,
      release.release,
      !release.active || published?.generation === environment.generation
        ? published?.manifest
        : undefined,
    );
    if (manifest)
      return {
        ready: true,
        delivery: deliveryFor(published, release.frontend_urls),
        release: release.release,
        active: Boolean(release.active),
        manifest: {
          hash: manifest.hash,
          cssUrl: manifest.cssUrl,
          bytes: manifest.bytes,
          contentRevision: manifest.contentRevision,
        },
        jobs: summaries,
      };
    return {
      ready: false,
      reason,
      failed: ["failed", "superseded"].includes(jobs[0]?.status),
      delivery: summaries[0]?.delivery,
      release: release.release,
      active: Boolean(release.active),
      jobs: summaries,
    };
  }
  async enqueue(agency, environment) {
    const jobs = await this.repository.enqueue(agency, environment);
    // Database acceptance is durable even when queue dispatch fails. Reconcile
    // retries dispatch without asking the editor to save the content again.
    await Promise.allSettled(jobs.map((id) => this.queue.dispatch(id)));
    return jobs;
  }
  async accept(agency, environmentId, token, event) {
    const environment = await this.repository.environment(
      agency,
      environmentId,
      { secrets: true },
    );
    if (!equalSecret(token, environment.credentials.token))
      throw new Error("Unauthorized content notification.");
    if (
      event.version !== 1 ||
      siteIdentifier(event.siteId) !== siteIdentifier(environment.site_id) ||
      event.event !== "content-changed"
    )
      throw new Error("Invalid content notification.");
    return this.enqueue(agency, environmentId);
  }
  async reconcile() {
    const ready = await this.repository.ready();
    return Promise.allSettled(ready.map((job) => this.queue.dispatch(job.id)));
  }
  async run(id, { signal: shutdown } = {}) {
    shutdown?.throwIfAborted();
    const claim = await this.repository.claim(id);
    if (claim.state === "done") return { state: "done" };
    if (claim.state === "busy") throw new QueueBusyError();
    const { job, owner, environment, release } = claim;
    const controller = new AbortController();
    const signal = shutdown
      ? AbortSignal.any([controller.signal, shutdown])
      : controller.signal;
    const run = (start) => interruptible(signal, start);
    let renewal;
    let phase = "Read content inventory";
    const heartbeat = setInterval(
      () => {
        if (renewal || signal.aborted) return;
        renewal = this.repository
          .assertCurrent(id, owner)
          .then(() => this.repository.renew(id, owner))
          .catch((error) => {
            controller.abort(
              error instanceof SupersededError ? error : new LeaseLostError(),
            );
          })
          .finally(() => {
            renewal = undefined;
          });
      },
      Math.min(5000, Math.floor(this.repository.leaseMs / 3)),
    );
    heartbeat.unref?.();
    const guard = () => {
      signal.throwIfAborted();
      return this.repository.assertCurrent(id, owner);
    };
    try {
      await this.repository.progress(
        claim,
        "inventory",
        "Read the current content snapshot.",
      );
      const source = this.source(environment);
      const snapshot = await run(() => source.snapshot({ signal }));
      let manifest = job.manifest;
      let notified = job.notifications;
      if (manifest && manifest.contentRevision === snapshot.contentRevision) {
        phase = "Check published manifest";
        const stored = await run(() =>
          this.manifests(environment).read(release.release, { signal }),
        );
        if (!samePublication(stored, manifest))
          throw new Error(
            "The published manifest changed. Start a new publication.",
          );
      } else {
        await guard();
        const artifact = await run(() =>
          this.artifacts.get(release.artifact_key, release.artifact_hash),
        );
        if (
          artifact.release !== release.release ||
          artifact.site !== environment.project
        )
          throw new Error("Compiler package scope mismatch.");
        phase = "Compile CSS";
        const key = styleKey(artifact, release, environment, snapshot);
        let result = this.#styles.read(key);
        const reused = Boolean(result);
        await this.repository.progress(
          claim,
          "compile",
          reused
            ? "Reuse verified CSS for the same blocks and classes."
            : "Build CSS for the blocks and classes in use.",
        );
        if (!reused) {
          const deadline = setTimeout(() => {
            controller.abort(
              new Error(`Compiler exceeded ${this.compileTimeoutMs} ms.`),
            );
          }, this.compileTimeoutMs);
          result = await run(() =>
            this.compiler.compile(artifact, snapshot, { signal }),
          ).finally(() => clearTimeout(deadline));
        }
        const { css, metadata } = result;
        await guard();
        phase = "Publish CSS and manifest";
        await this.repository.progress(
          claim,
          "publish",
          "Save the CSS file and commit its manifest.",
        );
        const publisher = StylePublisher.make()
          .disk(this.disk(environment.credentials.storage))
          .prefix(`styles/${environment.agency_id}/${environment.name}`)
          .scope({ site: environment.project, release: release.release })
          .manifests({
            write: async (result) => {
              signal.throwIfAborted();
              await verifyPublicCss(
                result,
                environment.credentials.storage,
                this.fetcher,
                signal,
              );
              await guard();
              await this.manifests(environment).write(result, { signal });
            },
          });
        manifest = await run(() =>
          publisher.publish(css, {
            ...metadata,
            ...(reused ? { buildMs: 0 } : {}),
            contentRevision: snapshot.contentRevision,
            jobId: id,
          }),
        );
        if (!reused) this.#styles.remember(key, { css, metadata });
        notified = [];
        await this.repository.checkpoint(id, owner, manifest, notified);
        await this.repository.recordEvent(
          job.agency_id,
          id,
          "published",
          "CSS and its manifest are available.",
        );
      }
      const waiting = [];
      let failure;
      for (const url of JSON.parse(release.frontend_urls)) {
        if (notified.includes(url)) continue;
        await guard();
        phase = "Refresh frontend";
        await this.repository.progress(
          claim,
          "refresh",
          "Ask the site to use the new CSS file.",
        );
        try {
          await run(() =>
            this.notify(url, environment.credentials.token, manifest, {
              signal,
            }),
          );
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof SupersededError) throw error;
          if (error instanceof ReleaseMismatchError) waiting.push(url);
          else if (!failure || !retryable(error)) failure = error;
          continue;
        }
        notified.push(url);
        await this.repository.checkpoint(id, owner, manifest, notified);
      }
      await guard();
      const current = (await this.repository.releases(job.agency_id)).find(
        (row) => row.id === release.id,
      );
      if (!current?.active) throw new SupersededError();
      if (current.frontend_urls !== release.frontend_urls) {
        await this.repository.defer(
          claim,
          0,
          "Frontend URLs changed. Check outstanding notifications.",
        );
        return { state: "waiting", manifest };
      }
      if (failure) throw failure;
      if (waiting.length) {
        // The CSS and manifest are published. A deployment that builds this
        // release reads them directly; the retry only refreshes its cache.
        // A worker can exit between saving the checkpoint and recording the event.
        const since =
          (await this.repository.publishedAt(id)) ?? Number(job.created_at);
        const elapsed = this.repository.clock() - since;
        const detail = `Waiting for ${waiting.join(", ")} to deploy release ${release.release}.`;
        if (elapsed < this.awaitDeploymentMs) {
          await this.repository.defer(
            claim,
            Math.min(
              this.awaitDeploymentMs - elapsed,
              60_000,
              Math.max(10_000, Math.floor(elapsed / 5)),
            ),
            detail,
          );
          return { state: "waiting", manifest };
        }
        await this.repository.finish(
          claim,
          "failed",
          `CSS published. Delivery timed out for release ${release.release} at ${waiting.join(", ")}.`,
        );
        return { state: "failed", manifest };
      }
      await this.repository.finish(claim, "succeeded");
      await this.repository.retireSuperseded(job.agency_id, release);
      return { state: "succeeded", manifest };
    } catch (error) {
      if (error instanceof LeaseLostError) return { state: "superseded" };
      if (shutdown?.aborted) {
        await this.repository.defer(
          claim,
          0,
          "Worker stopping. Resume on restart.",
        );
        return { state: "queued" };
      }
      if (error instanceof SupersededError) {
        // Only a revision conflict from the CMS needs a new generation. A newer
        // queued job, a disabled environment or a retired release already won.
        let current = true;
        try {
          await this.repository.assertCurrent(id, owner);
        } catch (conflict) {
          if (!(conflict instanceof SupersededError)) throw conflict;
          current = false;
        }
        await this.repository.finish(claim, "superseded", error.message);
        if (current) await this.enqueue(job.agency_id, job.environment_id);
        return { state: "superseded" };
      }
      const secrets = [
        environment.credentials.token,
        ...Object.values(environment.credentials.storage).filter(
          (v) => typeof v === "string" && v.length > 16,
        ),
      ];
      let message = `${phase}: ${String(error.message ?? "Publication failed.").slice(0, 1200)}`;
      for (const secret of secrets)
        message = message.replaceAll(secret, "[redacted]");
      const retry = retryable(error) && job.attempts < 5;
      await this.repository.finish(claim, retry ? "queued" : "failed", message);
      if (retry) throw new Error(message);
      return { state: "failed" };
    } finally {
      clearInterval(heartbeat);
      await renewal;
    }
  }
}
