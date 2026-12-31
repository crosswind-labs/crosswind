import { setTimeout as delay } from "node:timers/promises";
import {
  CloudError,
  scopePath,
  serviceUrl,
  validateCandidateUrl as candidateUrl,
} from "@crosswindcss/cloud";

import { count, positive, id, digest, timestamp, deliveryProgress } from "./setup-progress.mjs";

const incomplete = "INCOMPLETE_VERIFICATION_EVIDENCE";
const actions = {
  PUBLICATION_REQUIRES_SNAPSHOT:
    "Sync a complete published inventory from the CMS, then verify again.",
  RELEASE_NOT_ACTIVE: "Activate this release in the selected environment before verifying it.",
  JOB_FAILED: "Inspect the failed job and fix the publication before verifying again.",
  JOB_SUPERSEDED: "A newer job or edit replaced this one. Verify the current publication.",
  PUBLICATION_PENDING: "Wait for the current job to publish its stylesheet.",
  RECEIVERS_NOT_CONFIGURED: "Configure a notification receiver for this deployment.",
  DELIVERY_PENDING: "Wait for all required receivers to acknowledge this publication.",
  DELIVERY_FAILED: "Check the failed receiver and retry the job's notification.",
  VERIFICATION_WAIT_TIMED_OUT: "The time limit expired. Resume to check the remaining work.",
  INCOMPLETE_VERIFICATION_EVIDENCE:
    "Check the current job and delivery status. The service did not provide matching proof.",
  VERIFICATION_REQUEST_FAILED: "Check your connection and access to this environment, then resume.",
  UNAUTHORIZED: "Sign in again or provide a valid token for this service.",
  FORBIDDEN: "Run missing setup checks with an administrator for this environment.",
  SETUP_CHANGED_DURING_CHECK: "A setting or publication changed during the check. Verify again.",
  PAGE_NOT_FOUND: "Check the candidate URL or wait for deployment to finish.",
  CANDIDATE_ORIGIN_NOT_ENROLLED: "Register the candidate origin on this environment or release.",
  WEBSITE_UNAVAILABLE_OR_PROTECTED:
    "Keep preview protection enabled. Verify the candidate from an authorized runner.",
  CURRENT_STYLESHEET_LINK_NOT_FOUND: "Check the initial HTML for a link to the current stylesheet.",
  CSS_INTEGRITY_CHECK_FAILED: "Check the published CSS content type, length and digest.",
  CURRENT_PUBLICATION_REQUIRED: "Wait for a stylesheet for the latest accepted inventory.",
  PUBLICATION_CHECK_FAILED: "Check the public stylesheet and its manifest, then verify again.",
  CANDIDATE_CHECK_FAILED: "Check the candidate's initial HTML and stylesheet, then verify again.",
};

function evidence(proof, job, target, after = 0) {
  const status = proof?.status;
  const at = timestamp(proof?.at) ? proof.at : undefined;
  if (
    status === "passed" &&
    at !== undefined &&
    at >= after &&
    job?.status === "published" &&
    proof.release === job.release &&
    proof.jobId === job.id &&
    proof.generation === job.generation &&
    proof.publication === job.publication &&
    proof.hash === job.hash &&
    digest(job.hash) &&
    positive(job.publication) &&
    (target === undefined || proof.target === target)
  ) {
    const { release, jobId, generation, publication, hash } = proof;
    return { status, at, release, jobId, generation, publication, hash, ...(target && { target }) };
  }
  return {
    status:
      status === "passed"
        ? "stale"
        : ["pending", "stale", "failed"].includes(status)
          ? status
          : "unverified",
    ...(at !== undefined && { at }),
    ...(typeof proof?.code === "string" &&
      Object.hasOwn(actions, proof.code) && { code: proof.code }),
  };
}

function progress(setup, request) {
  const { job, content, generation, at } = setup;
  const delivery = deliveryProgress(setup.delivery);
  const deliveredAt = delivery?.receivers.reduce(
    (at, receiver) => Math.max(at, receiver.at ?? 0),
    0,
  );
  return {
    ...(timestamp(at) && { at }),
    ...(count(generation) && { generation }),
    content: {
      accepted: content?.accepted === true,
      ...(positive(content?.sequence) && { sequence: content.sequence }),
    },
    ...(id(job?.id) && {
      jobId: job.id,
      job: {
        id: job.id,
        status: ["queued", "running", "published", "failed", "superseded"].includes(job.status)
          ? job.status
          : "unknown",
        ...(timestamp(job.updatedAt) && { updatedAt: job.updatedAt }),
        ...(["queued", "compiling", "publishing", "published"].includes(job.phase) && {
          phase: job.phase,
        }),
      },
    }),
    checks: {
      publication: evidence(setup.checks?.publication, job),
      candidate: evidence(setup.checks?.candidate, job, request.url, deliveredAt),
    },
    ...(delivery && { delivery }),
  };
}

// Select just the next missing proof. A published job alone says nothing about delivery.
function nextStep(setup, result) {
  const { content, job, releases, generation } = setup;
  const { release, checks, delivery } = result;
  if (content?.accepted === false) return "PUBLICATION_REQUIRES_SNAPSHOT";
  if (
    content?.accepted !== true ||
    !positive(content.sequence) ||
    typeof content.revision !== "string" ||
    !content.revision.trim() ||
    !positive(generation) ||
    !timestamp(setup.at) ||
    !Array.isArray(releases?.active)
  )
    return incomplete;
  if (!releases.active.includes(release)) return "RELEASE_NOT_ACTIVE";
  if (!id(job?.id) || job.release !== release || !positive(job.generation)) return incomplete;
  if (job.generation !== generation || job.status === "superseded") return "JOB_SUPERSEDED";
  if (job.status === "failed") return "JOB_FAILED";
  if (job.status === "queued" || job.status === "running") return "PUBLICATION_PENDING";
  if (
    job.status !== "published" ||
    !timestamp(job.updatedAt) ||
    !digest(job.hash) ||
    !positive(job.publication) ||
    !setup.checks ||
    typeof setup.checks !== "object" ||
    Array.isArray(setup.checks)
  )
    return incomplete;
  if (checks.publication.status !== "passed") return "publication";
  if (!delivery) return incomplete;
  if (!delivery.required || setup.hasNotificationSecret === false)
    return "RECEIVERS_NOT_CONFIGURED";
  if (
    delivery.release !== release ||
    delivery.jobId !== job.id ||
    delivery.generation !== generation ||
    delivery.publication !== job.publication
  )
    return incomplete;
  const failures = delivery.receivers.filter((item) => item.status === "failed");
  if (failures.some((item) => item.code !== "RECEIVER_NOT_FOUND" || job.notification === "failed"))
    return "DELIVERY_FAILED";
  if (delivery.delivered < delivery.required) return "DELIVERY_PENDING";
  if (checks.candidate.status !== "passed") return "candidate";
}

function errorCode(error, fallback = "VERIFICATION_REQUEST_FAILED") {
  if (error?.code === "ACTIVE_RELEASE_REQUIRED") return "RELEASE_NOT_ACTIVE";
  return typeof error?.code === "string" && Object.hasOwn(actions, error.code)
    ? error.code
    : fallback;
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function scopeLabel(scope) {
  return `${scope.org}/${scope.site}/${scope.environment}`;
}

function resumeCommand({ scope, release, url }, v) {
  return [
    "crosswind verify",
    "--scope",
    scopeLabel(scope),
    "--release",
    release,
    "--url",
    shellQuote(url),
    ...(v.directory ? ["--directory", shellQuote(v.directory)] : []),
    ...(v.api ? ["--api", shellQuote(serviceUrl(v.api))] : []),
    "--wait",
    ...(v.timeout ? ["--timeout", String(Number(v.timeout))] : []),
    ...(v.json ? ["--json"] : []),
  ].join(" ");
}

function human(result) {
  const { scope, release, url, generation, job, checks, delivery } = result;
  const when = (item) => (item?.at === undefined ? "" : ` at ${new Date(item.at).toISOString()}`);
  const lines = [
    [scopeLabel(scope), release, generation && `generation ${generation}`]
      .filter(Boolean)
      .join(" · "),
    `Candidate ${url}`,
  ];
  if (result.at !== undefined) lines.push(`Checked at ${new Date(result.at).toISOString()}`);
  lines.push(
    result.content?.accepted ? `CMS sequence ${result.content.sequence}` : "CMS intake unconfirmed",
  );
  if (job)
    lines.push(
      `Job ${job.id} · ${job.status === "running" ? (job.phase ?? job.status) : job.status}`,
    );
  if (checks) lines.push(`Public CSS · ${checks.publication.status}${when(checks.publication)}`);
  if (delivery) {
    lines.push(`Receivers · ${delivery.delivered} of ${delivery.required} delivered`);
    for (const receiver of delivery.receivers)
      lines.push(
        `  ${receiver.kind} ${receiver.origin} (${receiver.id.slice(0, 8)}) · ${receiver.status}${receiver.code ? " · " + receiver.code : ""}${when(receiver)}`,
      );
  }
  if (checks)
    lines.push(`Candidate HTML and CSS · ${checks.candidate.status}${when(checks.candidate)}`);
  if (result.ok)
    lines.push("Verification passed. Check the rendered page separately in a browser.");
  else lines.push(result.error.code, result.next, `Resume with ${result.resume}`);
  return lines.join("\n");
}

export async function verifyCommand({ client, v, print, timeout = 300 }) {
  scopePath(client.scope);
  if (!id(v.release)) throw new CloudError("INVALID_RELEASE");
  if (!positive(timeout) || timeout * 1000 > 2_147_483_647)
    throw new CloudError("INVALID_WAIT_TIMEOUT");
  const { org, site, environment } = client.scope;
  const scope = { org, site, environment };
  const release = v.release;
  const url = candidateUrl(v.url);
  const request = { scope, release, url };
  const path = "/setup?" + new URLSearchParams({ release, url });
  const controller = new AbortController();
  const { signal } = controller;
  let result = request;
  let timer;

  async function verify() {
    let jobKey, publicationKey, probe;
    let confirming = false;
    let retryDelay = 1000;
    const attempted = new Set();
    for (;;) {
      signal.throwIfAborted();
      const setup = probe
        ? await client.scoped(`/checks/${probe}`, {
            method: "POST",
            signal,
            body: probe === "candidate" ? { release, url } : { release },
          })
        : await client.scoped(path, { signal });
      signal.throwIfAborted();
      if (
        setup?.scope?.org !== org ||
        setup.scope.site !== site ||
        setup.scope.environment !== environment ||
        (setup.release !== undefined && setup.release !== release)
      )
        return incomplete;
      result = { ...request, ...progress(setup, request) };
      const step = nextStep(setup, result);

      // Pin the first observed job. A concurrent save or replacement must start a new run.
      const key = JSON.stringify([
        setup.generation,
        setup.content?.sequence,
        setup.content?.revision,
        setup.job?.id,
      ]);
      if (jobKey !== undefined && key !== jobKey) return "JOB_SUPERSEDED";
      jobKey = key;
      if (setup.job?.status === "published") {
        const asset = JSON.stringify([setup.job.hash, setup.job.publication]);
        if (publicationKey !== undefined && asset !== publicationKey) return "JOB_SUPERSEDED";
        publicationKey = asset;
      }
      if (!probe && setup.ok === false) return errorCode(setup, incomplete);
      if (probe && setup.ok !== true) {
        if (setup.ok !== false) return incomplete;
        const fallback =
          probe === "candidate" ? "CANDIDATE_CHECK_FAILED" : "PUBLICATION_CHECK_FAILED";
        const code = errorCode(setup, errorCode(setup.checks?.[probe], fallback));
        if (probe !== "candidate" || !v.wait || code !== "PAGE_NOT_FOUND") return code;
        attempted.delete(probe);
        probe = undefined;
        await delay(retryDelay, undefined, { signal });
        retryDelay = Math.min(10_000, retryDelay * 2);
        continue;
      }
      if (step === undefined) {
        if (confirming) return;
        // Even a fully cached result needs an authoritative read after the last proof.
        confirming = true;
        probe = undefined;
        continue;
      }
      if (step === "candidate" || step === "publication") {
        if (confirming || attempted.has(step)) return incomplete;
        attempted.add(step);
        probe = step;
        continue;
      }
      if (confirming || !v.wait || !["PUBLICATION_PENDING", "DELIVERY_PENDING"].includes(step))
        return step;
      probe = undefined;
      await delay(retryDelay, undefined, { signal });
      retryDelay = Math.min(10_000, retryDelay * 2);
    }
  }

  let code;
  try {
    // A slow request counts against the same deadline as waiting between reads.
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve("VERIFICATION_WAIT_TIMED_OUT");
        controller.abort();
      }, timeout * 1000);
    });
    code = await Promise.race([verify(), deadline]);
  } catch (error) {
    code = errorCode(error);
  } finally {
    clearTimeout(timer);
  }
  const report = code
    ? {
        ok: false,
        ...result,
        error: { code },
        next: actions[code],
        resume: resumeCommand(request, v),
      }
    : { ok: true, ...result };
  if (code) process.exitCode = 1;
  print(v.json ? report : human(report));
}
