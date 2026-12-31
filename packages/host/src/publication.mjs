import { setTimeout as delay } from "node:timers/promises";
import { verifyPublicCss } from "./public-css.mjs";
import { deliveryFor, samePublication } from "./delivery.mjs";
import { observeFrontend } from "./frontend-observation.mjs";

/** Operations adapter. The supplied runtime can use local or hosted storage. */
export class CatalogPublication {
  static make(options) {
    return new this(options);
  }
  constructor({ runtime, fetch: fetcher = fetch, pollMs = 1000 }) {
    Object.assign(this, { runtime, fetcher, pollMs });
  }
  async active(context, repository) {
    const environment = await repository.environment(
      context.run.agency_id,
      context.config.environmentId,
      { secrets: true },
    );
    if (!environment.enabled || environment.project !== context.project.id)
      throw new Error("The compiler environment does not match this project.");
    const releases = (await repository.releases(context.run.agency_id))
      .filter(
        (release) =>
          release.active && release.environment_id === environment.id,
      )
      .map((release) => ({
        ...release,
        frontend_urls:
          typeof release.frontend_urls === "string"
            ? JSON.parse(release.frontend_urls)
            : release.frontend_urls,
      }));
    if (
      !releases.length ||
      releases.some((release) => !release.frontend_urls.length)
    )
      throw new Error(
        "Configure active compiler releases with frontend cache webhooks before publishing content.",
      );
    return { environment, releases };
  }
  async scope(context) {
    const runtime = await this.runtime();
    const { environment, releases } = await this.active(
      context,
      runtime.repository,
    );
    return {
      ...runtime,
      environment,
      releases,
      source: runtime.platform.source(environment),
      manifests: runtime.platform.manifests(environment),
    };
  }
  async prepare(context) {
    const { source } = await this.scope(context);
    if (!source.invalidate)
      throw new Error(
        "This content adapter does not support revision invalidation.",
      );
    context.signal.throwIfAborted();
    await source.snapshot({ signal: context.signal });
    const data = await source.invalidate(context.publicationId, {
      signal: context.signal,
    });
    return {
      status: "passed",
      detail:
        "The content revision is ready. Older builds cannot publish against this revision.",
      data,
    };
  }
  async publish(context) {
    const { platform, repository, environment, releases } =
      await this.scope(context);
    const agency = context.run.agency_id;
    let jobs =
      context.previous?.contentRevision === context.prepared.contentRevision &&
      context.previous?.environmentId === environment.id
        ? context.previous.jobs
        : null;
    if (jobs?.length) {
      const rows = await Promise.all(
        jobs.map((id) => repository.job(agency, id)),
      );
      if (
        rows.length !== releases.length ||
        new Set(rows.map((job) => job.release_id)).size !== releases.length ||
        rows.some(
          (job) =>
            job.environment_id !== environment.id ||
            job.generation !== environment.generation ||
            !releases.some((release) => release.id === job.release_id) ||
            job.status === "superseded" ||
            (job.status === "failed" && !job.manifest),
        )
      )
        jobs = null;
      else {
        for (const job of rows) {
          if (
            job.status === "failed" &&
            job.manifest?.contentRevision === context.prepared.contentRevision
          )
            await repository.retry(agency, job.id);
        }
      }
    }
    context.signal.throwIfAborted();
    jobs ??= await platform.enqueue(agency, environment.id);
    const data = {
      environmentId: environment.id,
      contentRevision: context.prepared.contentRevision,
      jobs,
    };
    await context.checkpoint(data);
    try {
      while (true) {
        context.signal.throwIfAborted();
        const all = await Promise.all(
          jobs.map((id) => repository.job(agency, id)),
        );
        // A successful deployment can retire an older release while we wait.
        const current = await this.active(context, repository);
        const rows = current.releases.map((release) => {
          const job = all.find((row) => row.release_id === release.id);
          if (
            !job ||
            job.generation !== current.environment.generation ||
            (job.manifest &&
              job.manifest.contentRevision !== data.contentRevision)
          )
            throw new Error(
              "The release or content revision changed. Retry publication.",
            );
          return job;
        });
        data.deliveries = current.releases.map((release, index) => {
          const job = rows[index];
          return {
            release: release.release,
            published: Boolean(job.manifest),
            ...deliveryFor(job, release.frontend_urls),
          };
        });
        const failed = rows.find((job) =>
          ["failed", "superseded"].includes(job.status),
        );
        if (failed)
          throw new Error(
            failed.error ??
              "A newer content publication replaced these jobs. Retry publication to use the current content.",
          );
        if (rows.every((job) => job.status === "succeeded")) {
          const missing = data.deliveries.find(
            (result) => result.status !== "acknowledged",
          );
          if (missing)
            throw new Error(
              `Unverified delivery for ${missing.release} at ${missing.outstanding.join(", ")}.`,
            );
          data.manifests = rows.map((job) => job.manifest);
          return {
            status: "passed",
            detail:
              "CSS and manifests are published. All registered frontend cache webhooks accepted the update.",
            data,
          };
        }
        for (const job of rows) {
          context.signal.throwIfAborted();
          if (job.status !== "queued" || Number(job.available_at) > Date.now())
            continue;
          try {
            await platform.run(job.id, { signal: context.signal });
          } catch (error) {
            await context.output(`Compiler job ${job.id}: ${error.message}`);
          }
        }
        await delay(this.pollMs, undefined, { signal: context.signal });
      }
    } catch (error) {
      return { status: "failed", detail: error.message, data };
    }
  }
  async verify(context) {
    const { source, manifests: manifestStore, environment, releases } = await this.scope(context);
    const snapshot = await source.snapshot({ signal: context.signal });
    const manifests = context.published?.manifests ?? [];
    if (
      !manifests.length ||
      manifests.some((manifest) => manifest.contentRevision !== snapshot.contentRevision)
    )
      throw new Error(
        "Content changed during publication. Retry publication to check the current content.",
      );
    for (const manifest of manifests) {
      context.signal.throwIfAborted();
      const stored = await manifestStore.read(manifest.release, {
        signal: context.signal,
      });
      if (
        !samePublication(stored, manifest) ||
        stored.site !== environment.project ||
        stored.contentRevision !== snapshot.contentRevision
      )
        throw new Error("The CSS manifest changed. Retry publication.");
      await verifyPublicCss(
        manifest,
        environment.credentials.storage,
        this.fetcher,
        context.signal,
      );
    }
    const observed = await observeFrontend({
      frontendUrl: context.target.frontendUrl,
      environment,
      releases,
      manifests,
      fetcher: this.fetcher,
      signal: context.signal,
      requirePageRevision: context.target.requirePageRevision,
      pageRevision: context.target.pageRevision,
    });
    // A new edit can land while a slow page or mirror is being read.
    const latest = await source.snapshot({ signal: context.signal });
    if (latest.contentRevision !== snapshot.contentRevision)
      throw new Error("Content changed during verification. Retry publication.");
    return {
      status: "passed",
      detail:
        observed.content === "current"
          ? "The page revision and linked stylesheet match the current publication."
          : "The linked stylesheet matches the publication. No content revision could be verified.",
      data: {
        contentRevision: snapshot.contentRevision,
        releases: manifests.map((manifest) => manifest.release),
        observed,
      },
    };
  }
}
