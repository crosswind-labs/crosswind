import { CloudError, scopePath } from "@crosswindcss/cloud";
import {
  checkProgress,
  deliveryProgress,
  id as validId,
  digest,
  count,
  timestamp,
} from "./setup-progress.mjs";

const names = ["content", "receiver", "publication", "frontend", "candidate", "live"];
const text = (value) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 256) : undefined;
const time = (ms) => (timestamp(ms) ? ms : undefined);
const stamp = (ms) => (time(ms) === undefined ? "" : ` · ${new Date(ms).toISOString()}`);
const target = (url) => checkProgress({ target: url })?.target || "";
const scopeId = ({ org, site, environment }) => `${org}/${site}/${environment}`;

function projectStatus(client, data, release) {
  if (
    !data?.scope ||
    scopePath(client.scope) !== scopePath(data.scope) ||
    !Array.isArray(data.releases?.active) ||
    !data.releases.active.every(validId) ||
    typeof data.content?.accepted !== "boolean" ||
    !count(data.content.sequence) ||
    !count(data.releases.registered) ||
    (data.generation !== undefined && !count(data.generation)) ||
    !data.checks ||
    (release && data.release && data.release !== release)
  )
    throw new CloudError("INVALID_SETUP_RESPONSE");
  const selected =
    release ?? (data.releases.active.length === 1 ? data.releases.active[0] : undefined);
  const checks = {};
  for (const name of names) {
    const check = checkProgress(data.checks[name]);
    if (check && selected && check.release && check.release !== selected) check.status = "stale";
    checks[name] = check ?? { status: "pending" };
  }
  const { accepted, sequence, revision, acceptedAt, siteId, documentCount } = data.content;
  const { job } = data;
  const delivery = deliveryProgress(data.delivery);
  return {
    scope: client.scope,
    release: selected,
    at: time(data.at),
    generation: data.generation,
    websiteUrl: target(data.websiteUrl),
    notificationUrl: target(data.notificationUrl),
    contentUrl: target(data.contentUrl),
    hasContentSecret: !!data.hasContentSecret,
    hasNotificationSecret: !!data.hasNotificationSecret,
    canAddEnvironment: !!data.canAddEnvironment,
    ...(data.connection && { connection: { at: time(data.connection.at) } }),
    content: {
      accepted,
      sequence,
      revision: text(revision),
      acceptedAt: time(acceptedAt),
      siteId: Number.isSafeInteger(siteId) ? siteId : text(siteId),
      documentCount: Number.isSafeInteger(documentCount) ? documentCount : undefined,
    },
    releases: { registered: data.releases.registered, active: data.releases.active },
    checks,
    ...(selected &&
      job?.release === selected &&
      validId(job.id) &&
      job.generation === data.generation && {
        job: {
          id: job.id,
          release: selected,
          generation: job.generation,
          status: text(job.status),
          phase: text(job.phase),
          updatedAt: time(job.updatedAt),
          publication: count(job.publication) ? job.publication : undefined,
          hash: digest(job.hash) ? job.hash : undefined,
        },
      }),
    ...(selected &&
      delivery?.release === selected &&
      delivery.generation === data.generation && { delivery }),
  };
}

function cmsStatus({ scope, at, generation, content, contentUrl, checks }) {
  const check = checks.content;
  const suffix = `--scope ${scopeId(scope)}`;
  let state = "accepted",
    next;
  if (contentUrl && check.status === "failed") {
    state = "probe_failed";
    next = `Check the enrolled endpoint and credential. Run crosswind doctor --check content ${suffix}.`;
  } else if (!content.accepted) {
    state = "waiting_for_snapshot";
    next = contentUrl
      ? `Sync the first published inventory from the CMS. A probe alone never submits a snapshot.`
      : `Submit the first complete inventory with crosswind snapshot --file <file> --sequence <n> ${suffix}.`;
  } else if (contentUrl && check.status === "passed" && check.sourceSequence > content.sequence) {
    state = "source_ahead";
    next = `Check the CMS retry queue. Cloud has not accepted sequence ${check.sourceSequence}.`;
  } else if (contentUrl && check.status === "passed" && check.sourceSequence < content.sequence) {
    state = "source_behind";
    next = "Check the CMS identity and restore history before resyncing.";
  }
  return { scope, at, generation, content, contentUrl, check, state, next };
}

function nextStep(status, cms) {
  const { scope, release, job, delivery, checks, releases } = status;
  const suffix = `--scope ${scopeId(scope)}`;
  if (cms.next) return cms.next;
  if (!release)
    return releases.active.length
      ? `Select a release with crosswind status --release <id> ${suffix}.`
      : `Publish the compiler with crosswind publish --file <file> --activate --wait ${suffix}.`;
  if (!releases.active.includes(release))
    return `Release ${release} is inactive. Check the deployment target.`;
  if (job && job.status !== "published")
    return job.status === "failed" || job.status === "superseded"
      ? `Inspect crosswind attempts ${job.id} ${suffix}.`
      : `Follow crosswind job ${job.id} --wait ${suffix}.`;
  if (!delivery)
    return `Read the latest Cloud setup state for ${release}. This service did not report receiver progress.`;
  if (!delivery.required || !status.hasNotificationSecret)
    return `Configure a receiver and signing secret. Run crosswind doctor --check receiver --release ${release} ${suffix}.`;
  if (!job || delivery.jobId !== job.id || delivery.publication !== job.publication)
    return `No matching delivery record for ${release}. Check crosswind jobs ${suffix}.`;
  if (delivery.delivered < delivery.required)
    return `Check the outstanding endpoints. Retry with crosswind notify ${job.id} ${suffix}.`;
  if (checks.publication.status !== "passed" || checks.candidate.status !== "passed")
    return `Run crosswind verify --release ${release} --url <candidate-url> --wait ${suffix}.`;
  if (checks.live.status === "pending" && checks.live.at)
    return `After a CMS save and delivery, run crosswind doctor --check frontend --release ${release} ${suffix}.`;
  return "Check the deployed page in a browser before changing traffic.";
}

function render(report, cmsOnly) {
  const { scope, at, content, job, delivery } = report;
  const lines = [`${scopeId(scope)}${report.release ? " · " + report.release : ""}${stamp(at)}`];
  lines.push(
    content.accepted
      ? `CMS accepted sequence ${content.sequence} · ${content.revision}${content.documentCount != null ? " · " + content.documentCount + " documents" : ""}${stamp(content.acceptedAt)}`
      : "CMS awaiting the first complete snapshot",
  );
  if (job)
    lines.push(
      `Job ${job.id} · generation ${job.generation} · ${job.phase}${stamp(job.updatedAt)}`,
    );
  const checks = cmsOnly ? { content: report.check } : report.checks;
  for (const [name, check] of Object.entries(checks)) {
    if (name === "content" && !report.contentUrl) continue;
    const subject = [name, check.release, check.target].filter(Boolean).join(" ");
    lines.push(
      `${subject} · ${check.status}${check.code ? " · " + check.code : ""}${stamp(check.at)}`,
    );
    if (name === "content" && check.sourceSequence)
      lines.push(`  Probed sequence ${check.sourceSequence} · ${check.documentCount} documents`);
  }
  if (delivery) {
    lines.push(`Receivers ${delivery.delivered}/${delivery.required} delivered`);
    for (const item of delivery.receivers)
      lines.push(
        `  ${item.kind} ${item.origin} (${item.id.slice(0, 8)}) · ${item.status}${stamp(item.at)}`,
      );
  }
  if (report.next) lines.push("", report.next);
  return lines.join("\n");
}

export async function setupCommand({ client, command, v, print }) {
  if (command === "usage") {
    print(await client.scoped("/usage"));
    return;
  }
  if (command === "settings") {
    const body = {};
    for (const [flag, field] of [
      ["website-url", "websiteUrl"],
      ["notification-url", "notificationUrl"],
      ["content-url", "contentUrl"],
      ["content-auth", "contentAuth"],
    ])
      if (v[flag] !== undefined) body[field] = v[flag];
    for (const [flag, field] of [
      ["notification-secret-env", "notificationSecret"],
      ["content-secret-env", "contentSecret"],
    ])
      if (v[flag]) {
        const value = process.env[v[flag]];
        if (!value) throw new CloudError("SECRET_ENVIRONMENT_VARIABLE_MISSING");
        body[field] = value;
      }
    if (!Object.keys(body).length) throw new CloudError("SETTINGS_REQUIRED");
    print(await client.scoped("/settings", { method: "PATCH", body }));
    return;
  }

  if (v.check && !names.includes(v.check)) throw new CloudError("INVALID_CHECK");
  const read = async () =>
    projectStatus(client, await client.setup({ release: v.release, url: v.url }), v.release);
  let status = await read();
  if (command === "cms") {
    const cms = cmsStatus(status);
    print(v.json ? cms : render(cms, true));
    return;
  }
  const results = [];
  if (command === "doctor") {
    const requested = v.check
      ? [v.check]
      : [
          ...(status.contentUrl ? ["content"] : []),
          "receiver",
          ...(status.release ? ["publication", "frontend"] : []),
        ];
    if (
      !status.release &&
      ((!v.check && status.releases.active.length > 1) ||
        requested.some((name) => ["publication", "frontend", "candidate"].includes(name)))
    )
      throw new CloudError("RELEASE_REQUIRED");
    for (const name of requested) {
      const result = await client.check(name, status.release, v.url);
      const proof = checkProgress(result.checks?.[name]);
      if (!proof || typeof result.ok !== "boolean") throw new CloudError("INVALID_SETUP_RESPONSE");
      results.push({
        check: name,
        ok: result.ok,
        ...proof,
        code: proof.code ?? (result.ok ? undefined : "CHECK_CONNECTION_FAILED"),
      });
    }
    status = await read();
    for (const item of results) {
      const saved = status.checks[item.check];
      const armed =
        item.check === "live" &&
        saved.status === "pending" &&
        saved.code === "SAVE_CONTENT_THEN_CHECK_FRONTEND";
      if (
        item.ok &&
        ((!armed && saved.status !== "passed") ||
          saved.at !== item.at ||
          saved.target !== item.target ||
          saved.generation !== item.generation ||
          saved.release !== item.release ||
          saved.jobId !== item.jobId)
      ) {
        Object.assign(item, { ok: false, status: "stale", code: "SETUP_CHANGED_DURING_CHECK" });
      }
    }
  }
  status.next = nextStep(status, cmsStatus(status));
  const failed = results.find((item) => !item.ok);
  if (failed) process.exitCode = 1;
  const report = results.length
    ? { ok: !failed, ...(failed && { error: { code: failed.code } }), results, status }
    : status;
  print(v.json ? report : [render(status), failed?.code].filter(Boolean).join("\n"));
}
